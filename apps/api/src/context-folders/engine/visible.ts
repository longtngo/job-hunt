import { setImmediate as breathe } from 'node:timers/promises';
import { runRg } from './rg';

const utf8 = new TextDecoder('utf-8', { fatal: true });
// Positive rule: letters, numbers, marks, punctuation, symbols and plain space only. That leaves out
// controls, format chars (bidi, ZWSP, BOM, ALM), line/paragraph separators and unassigned/private use.
// U+FFFD is a symbol, so it is refused explicitly (it is what invalid UTF-8 decodes to).
const GOOD_CHARS = /^[\p{L}\p{N}\p{M}\p{P}\p{S} ]+$/u;
export const goodText = (s: string) => GOOD_CHARS.test(s) && !s.includes('\ufffd');
export const EXTENSIONS = ['.md', '.markdown', '.txt'];

// `path` is root-relative with "/" separators and must already be valid text.
export function isVisiblePath(path: string, include: string[] | 'all'): boolean {
  if (!goodText(path)) return false;
  if (!EXTENSIONS.some((e) => path.endsWith(e))) return false;
  const segs = path.split('/');
  if (segs.some((s) => s.startsWith('.') || s === 'node_modules')) return false;
  return include === 'all' || include.includes(segs[0]);
}

// rg --files already skips ignored, hidden, over-1MB files, symlinks and non-regular files;
// this adds the name rules rg cannot express.
export async function visibleFiles(root: string, include: string[] | 'all'): Promise<string[]> {
  const { stdout, stderr, code, timedOut } = await runRg(root, ['--files', '--null'], { front: true });
  // 0 = files found, 1 = none. 2 is accepted only when every stderr line says a directory vanished or was unreadable
  // mid-walk (the tree is written to all day; stdout still holds the rest). Anything else, a timeout or a kill (null) fails.
  if (code !== 0 && code !== 1 && !(code === 2 && !timedOut && benignStderr(stderr))) throw new Error('rg failed');
  const out: string[] = [];
  let n = 0;
  for (const raw of splitNul(stdout!)) {
    // The app answers its pages on this thread too: 346,000 names in one go held it for 500 ms.
    if (++n % 2000 === 0) await breathe();
    let name: string;
    try { name = utf8.decode(raw); } catch { continue; }
    if (name.startsWith('./')) name = name.slice(2);
    if (isVisiblePath(name, include)) out.push(name);
  }
  return out;
}

const BENIGN = /^rg: .+: (No such file or directory|Permission denied) \(os error (2|13)\)$/;
function benignStderr(stderr: string): boolean {
  const lines = stderr.split('\n').filter((l) => l !== '');
  return lines.length > 0 && lines.every((l) => BENIGN.test(l));
}

function splitNul(b: Buffer): Buffer[] {
  const parts: Buffer[] = [];
  let s = 0;
  for (let i = b.indexOf(0); i >= 0; i = b.indexOf(0, s)) { parts.push(b.subarray(s, i)); s = i + 1; }
  return parts;
}
