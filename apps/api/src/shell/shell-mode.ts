export interface ShellMode {
  token: string;
  webDir?: string;
  claudeBin?: string;
  claudeConfigDir?: string;
  browsersPath?: string;
  restart: boolean;
  chromeSandbox: boolean;
}

/** Desktop-shell mode is on only when the shell passed a non-empty token. */
export function captureShellMode(env: NodeJS.ProcessEnv): ShellMode | null {
  const token = env.JOB_HUNT_SHELL_TOKEN;
  if (!token) return null;
  return {
    token,
    webDir: env.JOB_HUNT_WEB_DIR,
    claudeBin: env.CLAUDE_BIN,
    claudeConfigDir: env.CLAUDE_CONFIG_DIR,
    browsersPath: env.PLAYWRIGHT_BROWSERS_PATH,
    restart: env.JOB_HUNT_RESTART === '1',
    chromeSandbox: env.JOB_HUNT_CHROME_SANDBOX !== '0',
  };
}

// Captured once at load, then removed so child processes never inherit the token.
export const SHELL: ShellMode | null = captureShellMode(process.env);
delete process.env.JOB_HUNT_SHELL_TOKEN;
