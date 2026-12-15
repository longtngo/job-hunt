// Date-based versions: YYYY.M.N (no zero padding). Must stay in step with TAG_RE in apps/desktop/src/updates.ts.
import { readFileSync, writeFileSync } from 'node:fs';

const VERSION_RE = /^(\d{4})\.([1-9]|1[0-2])\.(0|[1-9]\d*)$/;

export function nextVersion(current, today) {
  const year = today.getFullYear();
  const month = today.getMonth() + 1;
  if (current === '0.0.0') return `${year}.${month}.0`;
  const m = VERSION_RE.exec(current);
  if (!m) throw new Error(`not a YYYY.M.N version: ${current}`);
  const [cy, cm, cn] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (cy === year && cm === month) return `${year}.${month}.${cn + 1}`;
  if (cy < year || (cy === year && cm < month)) return `${year}.${month}.0`;
  throw new Error(`current ${current} is later than today (${year}.${month})`);
}

if (import.meta.main) {
  const file = new URL('../package.json', import.meta.url);
  const pkg = JSON.parse(readFileSync(file, 'utf8'));
  pkg.version = nextVersion(pkg.version, new Date());
  // ponytail: re-serialising normalises hand formatting of package.json; upgrade path: regex-replace only the version line.
  writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`);
  console.log(pkg.version);
}
