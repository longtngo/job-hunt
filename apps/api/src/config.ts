import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export interface Config {
  home: string;
  port: number;
  fakeAi: boolean;
  fakeReader: boolean;
}

/** Only "fake" selects a fake; unset or empty is real mode; any other value is a typo that must not silently run real mode. */
function isFake(env: NodeJS.ProcessEnv, name: 'JOB_HUNT_AI' | 'JOB_HUNT_READER'): boolean {
  const v = env[name];
  if (v === undefined || v === '') return false;
  if (v === 'fake') return true;
  throw new Error(`Invalid ${name}: "${v}". Set it to "fake" or leave it unset.`);
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const fakeAi = isFake(env, 'JOB_HUNT_AI');
  const fakeReader = isFake(env, 'JOB_HUNT_READER');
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
  };
}
