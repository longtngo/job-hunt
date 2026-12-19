// Stamps the built extension: manifest `version` from the repo package.json and `version_name` from a content hash
// of every other file, so the web app can tell whether the installed extension matches the one it ships.
// Run after the vite builds:  node scripts/stamp.mjs  (from apps/extension)
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// manifest.json is excluded: it carries the hash itself.
function filesOf(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => relative(dir, join(e.parentPath, e.name)).split(sep).join('/'))
    .filter((p) => p !== 'manifest.json')
    .sort();
}

export function stampManifest(distDir, version) {
  const h = createHash('sha256');
  for (const p of filesOf(distDir)) {
    h.update(p + '\0');
    h.update(readFileSync(join(distDir, p)));
  }
  const hash = h.digest('hex').slice(0, 12);
  const path = join(distDir, 'manifest.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  writeFileSync(path, JSON.stringify({ ...manifest, version, version_name: hash }, null, 2) + '\n');
  return { hash };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const here = fileURLToPath(new URL('.', import.meta.url));
  const { version } = JSON.parse(readFileSync(join(here, '../../../package.json'), 'utf8'));
  console.log(`stamped ${stampManifest(join(here, '../../../dist/apps/extension'), version).hash}`);
}
