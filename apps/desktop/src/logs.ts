import { mkdirSync, appendFileSync, renameSync, statSync } from 'node:fs';
import { dirname } from 'node:path';

export class RotatingLog {
  private size: number;

  constructor(
    private readonly file: string,
    private readonly maxBytes = 10 * 1024 ** 2,
  ) {
    try {
      this.size = statSync(file).size;
    } catch {
      this.size = 0;
    }
  }

  write(line: string): void {
    const text = `${line}\n`;
    const bytes = Buffer.byteLength(text);
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      if (this.size > 0 && this.size + bytes > this.maxBytes) {
        renameSync(this.file, `${this.file}.1`); // replaces the previous .1: one old file kept
        this.size = 0;
      }
      appendFileSync(this.file, text);
      this.size += bytes;
    } catch {
      // ponytail: a log that cannot be written must never take the app down; the line is dropped.
    }
  }
}

/** Replace the user's home directory (at a path boundary) with `~`. */
export function redactHome(text: string, home: string): string {
  const h = home.replace(/[\\/]+$/, '');
  if (!h) return text;
  return text.replace(new RegExp(`${h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w.-])`, 'g'), '~');
}
