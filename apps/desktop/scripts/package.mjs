// Packages the desktop app. Needs api, web and desktop built (CI and `nx run desktop:package` do that first).
//   node apps/desktop/scripts/package.mjs --mac | --linux dir   (extra arguments go to electron-builder)
// Prepares dist/apps/api/node_modules (the bundle's externals only, from the root lockfile), points electron-builder at the
// Claude binary for this machine and gives the app the root package.json version.
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { builtinModules, createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const appDir = join(root, 'apps', 'desktop');
const apiDir = join(root, 'dist', 'apps', 'api');
const rootPkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

/** The npm packages a webpack bundle requires at run time: `require("x")` / `require("@s/x/sub")`, minus node built-ins. */
export function externalsOf(source) {
  const names = new Set();
  for (const m of source.matchAll(/\brequire\("([^"]+)"\)/g)) {
    const spec = m[1];
    if (
      spec.startsWith('.') ||
      spec.startsWith('/') ||
      spec.startsWith('node:') ||
      builtinModules.includes(spec.split('/')[0])
    )
      continue;
    names.add(
      spec.startsWith('@')
        ? spec.split('/').slice(0, 2).join('/')
        : spec.split('/')[0],
    );
  }
  return [...names].sort();
}

/** A package.json for dist/apps/api: each external at the root's version range. A name the root does not list is a build error. */
export function apiPackageJson(externals, deps) {
  const missing = externals.filter((n) => !deps[n]);
  if (missing.length)
    throw new Error(
      `the API bundle requires ${missing.join(', ')}, which the root package.json does not list`,
    );
  return {
    name: '@jh/api',
    version: rootPkg.version,
    private: true,
    dependencies: Object.fromEntries(externals.map((n) => [n, deps[n]])),
  };
}

/** Every installed `name@version` under a node_modules folder (nested ones too) that is not a package key of the lockfile text. */
export function versionsNotInLockfile(nodeModules, lockText) {
  const keys = new Set(
    [
      ...lockText.matchAll(/^ {2}'?((?:@[^/\s']+\/)?[^@\s']+)@([^('\s:]+)/gm),
    ].map((m) => `${m[1]}@${m[2]}`),
  );
  const drift = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir)) {
      if (e.startsWith('.')) continue;
      const p = join(dir, e);
      if (e.startsWith('@')) {
        walk(p);
        continue;
      }
      if (!existsSync(join(p, 'package.json'))) continue;
      const { name, version } = JSON.parse(
        readFileSync(join(p, 'package.json'), 'utf8'),
      );
      if (!keys.has(`${name}@${version}`)) drift.push(`${name}@${version}`);
      if (existsSync(join(p, 'node_modules'))) walk(join(p, 'node_modules'));
    }
  };
  walk(nodeModules);
  return drift;
}

if (import.meta.main) {
  const pkg = apiPackageJson(
    externalsOf(readFileSync(join(apiDir, 'main.js'), 'utf8')),
    { ...rootPkg.devDependencies, ...rootPkg.dependencies },
  );
  writeFileSync(
    join(apiDir, 'package.json'),
    `${JSON.stringify(pkg, null, 2)}\n`,
  );
  // The root lockfile pins what the root resolved; pnpm keeps those versions for the names kept. Hoisted: no symlinks to copy.
  copyFileSync(join(root, 'pnpm-lock.yaml'), join(apiDir, 'pnpm-lock.yaml'));
  writeFileSync(
    join(apiDir, 'pnpm-workspace.yaml'),
    'packages: []\nnodeLinker: hoisted\n',
  );
  rmSync(join(apiDir, 'node_modules'), { recursive: true, force: true });
  execFileSync(
    'pnpm',
    ['install', '--prod', '--no-frozen-lockfile', '--ignore-scripts'],
    { cwd: apiDir, stdio: 'inherit' },
  );
  // Not frozen, so prove pnpm kept the root's versions.
  const drift = versionsNotInLockfile(
    join(apiDir, 'node_modules'),
    readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8'),
  );
  if (drift.length)
    throw new Error(
      `installed versions that the root pnpm-lock.yaml does not list: ${drift.join(', ')}`,
    );

  const { devClaudeBin } = createRequire(import.meta.url)(
    join(root, 'dist', 'apps', 'desktop', 'app-paths.js'),
  );
  const electronVersion = createRequire(join(root, 'package.json'))(
    'electron/package.json',
  ).version;
  // The ROOT's electron-builder, pointed at apps/desktop. Never `pnpm exec` there: apps/desktop is not a workspace member, so pnpm
  // would install an unlocked electron-builder and electron from the registry into it and write a pnpm-lock.yaml.
  const bin = join(root, 'node_modules', '.bin', 'electron-builder');
  console.log(`electron-builder from ${bin}`);
  const args = [
    '--projectDir',
    appDir,
    '--config',
    join(appDir, 'electron-builder.yml'),
    `-c.extraMetadata.version=${rootPkg.version}`,
    `-c.electronVersion=${electronVersion}`, // electron-builder cannot resolve a range, and the app lists no electron
    ...process.argv.slice(2),
  ];
  execFileSync(bin, args, {
    cwd: appDir, // electron-builder.yml paths are relative to it
    stdio: 'inherit',
    env: {
      ...process.env,
      JH_CLAUDE_DIR: relative(appDir, dirname(devClaudeBin(root))),
    },
  });
}
