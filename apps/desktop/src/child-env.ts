import { join } from 'node:path';

const KEEP = new Set(['PATH', 'HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'SHELL']);
const DROP = [/^(ANTHROPIC_|CLAUDE_CODE_)/, /^CLAUDE_SECURESTORAGE_CONFIG_DIR$/, /^PLAYWRIGHT_.*DOWNLOAD_HOST$/];

/** Environment for the server child: an allowlist of the parent's, plus `vars`, minus secrets (even from `vars`). */
export function childEnv(parent: NodeJS.ProcessEnv, vars: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(parent)) if (KEEP.has(k) && v !== undefined) env[k] = v;
  Object.assign(env, vars);
  for (const k of Object.keys(env)) if (DROP.some((re) => re.test(k))) delete env[k];
  return env;
}

/**
 * The API child's whole environment. Its Claude login lives in the app's own folder, never the friend's `~/.claude`; the packaged app
 * never takes the fake AI or reader from its environment (dev and smoke runs do).
 */
export function apiEnv(o: { parent: NodeJS.ProcessEnv; userData: string; port: number; apiTmp: string; claudeBin: string; webDir: string; packaged: boolean }): Record<string, string> {
  const vars: Record<string, string> = {
    JOB_HUNT_HOME: join(o.userData, 'home'),
    PORT: String(o.port),
    CLAUDE_BIN: o.claudeBin,
    CLAUDE_CONFIG_DIR: join(o.userData, 'claude'),
    ENABLE_CLAUDEAI_MCP_SERVERS: '0',
    PLAYWRIGHT_BROWSERS_PATH: join(o.userData, 'browsers'),
    JOB_HUNT_WEB_DIR: o.webDir,
    TMPDIR: o.apiTmp,
    NO_COLOR: '1',
  };
  // ponytail: dev and smoke runs pick the fake AI / reader from their own environment; a packaged app never does.
  if (!o.packaged) for (const k of ['JOB_HUNT_AI', 'JOB_HUNT_READER']) if (o.parent[k]) vars[k] = o.parent[k] as string;
  return childEnv(o.parent, vars);
}
