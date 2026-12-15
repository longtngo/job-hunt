// Writes install.sh for one release: node apps/desktop/scripts/make-install-sh.mjs <dmg path> <version> [out file]
// The script holds the DMG's exact release URL and SHA-256. Every value that lands in it is checked first, so a hostile
// file name, version or repo name is refused instead of quoted.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION_RE = /^\d{4}\.([1-9]|1[0-2])\.(0|[1-9]\d*)$/; // same shape as the release tags (updates.ts TAG_RE)
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const FILE_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*\.dmg$/; // no leading '-'
const here = dirname(fileURLToPath(import.meta.url));

function makeInstallSh({ dmgName, dmgBytes, version, repo, template }) {
  if (!VERSION_RE.test(version))
    throw new Error(`not a release version: ${JSON.stringify(version)}`);
  if (!REPO_RE.test(repo))
    throw new Error(`not an owner/name repo: ${JSON.stringify(repo)}`);
  if (!FILE_RE.test(dmgName))
    throw new Error(`unexpected DMG file name: ${JSON.stringify(dmgName)}`);
  const values = {
    '@VERSION@': version,
    '@DMG_URL@': `https://github.com/${repo}/releases/download/v${version}/${dmgName}`,
    '@SHA256@': createHash('sha256').update(dmgBytes).digest('hex'),
  };
  // A function replacer: the values are never read as replacement patterns ($&, $1...).
  return template.replace(/@(VERSION|DMG_URL|SHA256)@/g, (m) => values[m]);
}

if (import.meta.main) {
  const [dmg, version, out = 'install.sh'] = process.argv.slice(2);
  if (!dmg || !version) {
    console.error('usage: make-install-sh.mjs <dmg path> <version> [out file]');
    process.exit(2);
  }
  const text = makeInstallSh({
    dmgName: basename(dmg),
    dmgBytes: readFileSync(dmg),
    version,
    repo: process.env.GITHUB_REPOSITORY || 'longtngo/job-hunt',
    template: readFileSync(join(here, '..', 'install.sh.tmpl'), 'utf8'),
  });
  writeFileSync(out, text, { mode: 0o755 });
}
