import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname } from 'node:path';

function readPort(file: string): number | null {
  try {
    const text = readFileSync(file, 'utf8').trim();
    const port = /^\d{1,5}$/.test(text) ? Number(text) : 0;
    return port >= 1 && port <= 65535 ? port : null;
  } catch {
    return null;
  }
}

/** Reuse the saved port while it is still free; otherwise pick a new one and save it. */
export async function loadOrPickPort(
  file: string,
  isFree: (p: number) => Promise<boolean>,
  pick: () => Promise<number>,
): Promise<{ port: number; changed: boolean }> {
  const saved = readPort(file);
  if (saved !== null && (await isFree(saved))) return { port: saved, changed: false };
  const port = await pick();
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${port}\n`);
  return { port, changed: true };
}

/** Binds `port` on loopback and releases it at once: the port when it was free, null when it was not. Port 0 asks the OS for one. */
export function listenOnce(port: number): Promise<number | null> {
  return new Promise((resolve) => {
    const s = createServer();
    s.once('error', () => resolve(null));
    s.listen(port, '127.0.0.1', () => {
      const bound = (s.address() as { port: number }).port;
      s.close(() => resolve(bound));
    });
  });
}

/** Below both OS ephemeral ranges (macOS 49152-65535, Linux 32768-60999), so an outgoing connection never holds it. */
export const PORT_RANGE = { min: 20000, max: 29999 };

/** Where the Chrome extension looks for the app. `@jh/shared` keeps a copy, pinned by a test that reads this one line as text. */
export const FIXED_PORTS: readonly number[] = [27481, 21863, 24719, 29137, 22591, 26347, 23029, 28603, 20771, 25913];

/** The first free `fixed` port, else one from `range` at random (a few tries), else whatever the OS gives; 0 only if even that fails. */
export async function pickPort(
  listen: (p: number) => Promise<number | null> = listenOnce,
  { fixed = FIXED_PORTS, range = PORT_RANGE, random = Math.random, tries = 20 }: { fixed?: readonly number[]; range?: { min: number; max: number }; random?: () => number; tries?: number } = {},
): Promise<number> {
  for (const p of fixed) if ((await listen(p)) !== null) return p;
  for (let i = 0; i < tries; i++) {
    const p = range.min + Math.floor(random() * (range.max - range.min + 1));
    if ((await listen(p)) !== null) return p;
  }
  return (await listen(0)) ?? 0;
}
