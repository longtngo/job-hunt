// Exported names that nothing uses:  node scripts/unused-exports.mjs
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const SOURCE = /^(apps|libs|scripts|site)\/.*\.[cm]?[jt]sx?$/s;
const WORD = /[$\p{ID_Continue}]+/gu;
// Default exports are left out: their importer picks its own name.
const EXPORT = /^export\s+(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:const\s+enum|const|let|var|function(?:\s*\*)?|class|type|interface|enum)(?:\s+|(?<=\*))([$\p{ID_Continue}]+)/gmu;

/**
 * The exports whose name is written once in all of `files` ([path, text] pairs): at the export itself.
 * ponytail: by name, not by import, so a namesake, a comment or `export { a }` counts as a use. Upgrade path: knip.
 */
export function unusedExports(files) {
  const seen = new Map();
  for (const [, text] of files) for (const [word] of text.matchAll(WORD)) seen.set(word, (seen.get(word) ?? 0) + 1);
  return files.flatMap(([file, text]) =>
    [...text.matchAll(EXPORT)].filter(([, name]) => seen.get(name) === 1).map((m) => ({ file, name: m[1], line: text.slice(0, m.index).split('\n').length })));
}

if (import.meta.main) {
  const root = join(import.meta.dirname, '..');
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 })
    .split('\0').filter((f) => SOURCE.test(f) && existsSync(join(root, f))).map((f) => [f, readFileSync(join(root, f), 'utf8')]);
  const found = unusedExports(files);
  for (const u of found) console.log(`${u.file}:${u.line} ${u.name}`);
  process.exitCode = found.length ? 1 : 0;
}
