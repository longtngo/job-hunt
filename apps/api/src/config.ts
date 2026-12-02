import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export interface Config {
  home: string;
  port: number;
  fakeAi: boolean;
  fakeReader: boolean;
  allowCustomMcp: boolean;
}

/** Only `onValue` turns a flag on; unset or empty is off; any other value is a typo that must not silently pick a side. */
function flag(env: NodeJS.ProcessEnv, name: string, onValue: string): boolean {
  const v = env[name];
  if (v === undefined || v === '') return false;
  if (v === onValue) return true;
  throw new Error(`Invalid ${name}: "${v}". Set it to "${onValue}" or leave it unset.`);
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const fakeAi = flag(env, 'JOB_HUNT_AI', 'fake');
  const fakeReader = flag(env, 'JOB_HUNT_READER', 'fake');
  const explicitHome = env.JOB_HUNT_HOME;
  // I17: tests must never touch the real home.
  if ((fakeAi || fakeReader) && !explicitHome) {
    throw new Error(
      'Refusing to use fake AI/reader against the default home; set JOB_HUNT_HOME',
    );
  }
  const rawPort = env.PORT ?? '3333';
  const port = Number(rawPort);
  if (!/^\d+$/.test(rawPort) || port < 1 || port > 65535) {
    throw new Error(`Invalid PORT: ${rawPort}`);
  }
  return {
    home: explicitHome ? resolve(explicitHome) : join(homedir(), '.job-hunt'),
    port,
    fakeAi,
    fakeReader,
    allowCustomMcp: flag(env, 'JOB_HUNT_ALLOW_CUSTOM_MCP', '1'),
  };
}
