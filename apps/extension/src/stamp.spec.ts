import { mkdirSync, renameSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stampManifest } from '../scripts/stamp.mjs';

const made: string[] = [];
afterEach(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); });

function fixture(): string {
  const dir = mkdtempSync(join(tmpdir(), 'stamp-'));
  made.push(dir);
  mkdirSync(join(dir, 'sub'));
  writeFileSync(join(dir, 'manifest.json'), '{"manifest_version":3,"version":"0.0.1"}');
  writeFileSync(join(dir, 'a.js'), 'a');
  writeFileSync(join(dir, 'sub/b.js'), 'b');
  return dir;
}
const manifest = (dir: string) => JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));

describe('stampManifest', () => {
  it('stamps version and a 12-hex version_name', () => {
    const dir = fixture();
    const { hash } = stampManifest(dir, '2026.12.4');
    expect(manifest(dir).version).toBe('2026.12.4');
    expect(manifest(dir).version_name).toMatch(/^[0-9a-f]{12}$/);
    expect(manifest(dir).version_name).toBe(hash);
  });

  it('hash ignores manifest.json and is stable across directories', () => {
    const a = fixture();
    const b = fixture();
    const first = stampManifest(a, '2026.12.4').hash;
    writeFileSync(join(b, 'manifest.json'), '{"manifest_version":3,"version":"0.0.1","description":"changed"}');
    expect(stampManifest(b, '2026.12.4').hash).toBe(first);
    // stamping twice is a no-op on the hash (version_name now sits in manifest.json, which is ignored)
    expect(stampManifest(a, '2026.12.4').hash).toBe(first);
  });

  it('hash changes when any other file changes', () => {
    const a = fixture();
    const b = fixture();
    writeFileSync(join(b, 'sub/b.js'), 'bb');
    expect(stampManifest(b, '2026.12.4').hash).not.toBe(stampManifest(a, '2026.12.4').hash);
  });

  it('hash changes when a file is renamed', () => {
    const a = fixture();
    const b = fixture();
    renameSync(join(b, 'a.js'), join(b, 'c.js'));
    expect(stampManifest(b, '2026.12.4').hash).not.toBe(stampManifest(a, '2026.12.4').hash);
  });
});
