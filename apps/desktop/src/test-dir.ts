import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** A fresh temp dir whose child component has a space, newline, $, |, [, * and a leading dash. */
export function hostileDir(): string {
  const dir = join(mkdtempSync(join(tmpdir(), 'jhd-')), '-a b\n$HOME|[x]*');
  mkdirSync(dir, { recursive: true });
  return dir;
}
