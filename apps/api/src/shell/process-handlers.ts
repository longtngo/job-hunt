import { writeSync } from 'node:fs';

/** Writes a crash line to stderr before the process exits; console.error can be cut off by process.exit on a pipe. */
export function writeCrash(m: string): void {
  try {
    writeSync(2, m.endsWith('\n') ? m : m + '\n');
  } catch {
    // eslint-disable-next-line no-restricted-properties -- the last way to say why the process is dying
    console.error(m); // EAGAIN on a full non-blocking pipe
  }
}

/** Under the desktop shell nobody reads an unhandled rejection: log it and exit so the shell sees the crash. */
export function installShellProcessHandlers(log: (m: string) => void): void {
  process.on('unhandledRejection', (reason) => {
    log(`unhandledRejection: ${reason instanceof Error ? (reason.stack ?? reason.message) : String(reason)}`);
    process.exit(1);
  });
}
