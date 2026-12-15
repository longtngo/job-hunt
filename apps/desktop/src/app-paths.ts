import { createRequire } from 'node:module';
import { join } from 'node:path';

interface AppPaths {
  apiEntry: string;
  webDir: string;
  claudeBin: string;
}

export function devClaudeBin(repoRoot: string): string {
  // pnpm keeps the SDK and its per-platform binary package out of the root node_modules: walk provider -> SDK -> binary.
  let req = createRequire(join(repoRoot, 'package.json'));
  req = createRequire(req.resolve('ai-sdk-provider-claude-code'));
  req = createRequire(req.resolve('@anthropic-ai/claude-agent-sdk'));
  return req.resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/claude`);
}

/**
 * Where the API entry, web build and Claude binary live. Packaged: electron-builder's extraResources. Unpackaged (dev, smoke):
 * the repo's dist folders; the three can be overridden by env (JOB_HUNT_API_ENTRY, JOB_HUNT_WEB_DIR, CLAUDE_BIN) for tests.
 */
export function appPaths(o: { packaged: boolean; resourcesPath: string; repoRoot: string; env: NodeJS.ProcessEnv }): AppPaths {
  if (o.packaged) {
    // ponytail: the packaged layout is fixed, so the env overrides are not read there.
    return {
      apiEntry: join(o.resourcesPath, 'api', 'main.js'),
      webDir: join(o.resourcesPath, 'web'),
      claudeBin: join(o.resourcesPath, 'claude', 'claude'),
    };
  }
  return {
    apiEntry: o.env.JOB_HUNT_API_ENTRY || join(o.repoRoot, 'dist', 'apps', 'api', 'main.js'),
    webDir: o.env.JOB_HUNT_WEB_DIR || join(o.repoRoot, 'dist', 'apps', 'web'),
    claudeBin: o.env.CLAUDE_BIN || devClaudeBin(o.repoRoot),
  };
}
