import { UsageError } from '../context-folders/engine/args';
import { readFolderFile, type ContextFolders } from '../context-folders/context-folders';

/** Report texts as the context folders show them (redacted): the only way a report's text may reach the AI. */

/** The folders could not be opened: no report of the batch is at fault. */
export class ReportsNotStarted extends Error {
  /** The cause's code or name, safe to log: its message may hold a path. */
  readonly kind: string;
  constructor(cause: unknown) {
    super('the context folders could not be opened');
    const { code, name } = (cause ?? {}) as { code?: unknown; name?: unknown };
    this.kind = typeof code === 'string' ? code : String(name);
  }
}

const MAX_PAGES = 40;
const MAX_LETTERS = 400_000;

/**
 * The text of each path. `null`: the folders answer "not found" for it. Anything else that goes wrong throws; an abort throws the
 * signal's reason. `ms` bounds the batch.
 */
export async function readTexts(folders: ContextFolders, paths: string[], signal: AbortSignal, ms = 120_000): Promise<Map<string, string | null>> {
  signal.throwIfAborted();
  const bound = AbortSignal.any([signal, AbortSignal.timeout(ms)]);
  const ended = new Promise<never>((_, reject) => bound.addEventListener('abort', () => reject(bound.reason), { once: true }));
  ended.catch(() => undefined); // may fire with no read waiting on it
  try {
    const texts = new Map<string, string | null>();
    for (const path of paths) {
      let text: string | null = '';
      let offset: number | null = 1;
      for (let page = 0; offset !== null && page < MAX_PAGES && text.length < MAX_LETTERS; page++) {
        const read: Awaited<ReturnType<typeof readFolderFile>> | null = await Promise.race([readFolderFile(folders, path, offset, 400), ended]).catch((e: Error) => {
          if (e.message === 'not found') return null;
          throw e;
        });
        if (!read) {
          text = null;
          break;
        }
        text += (page ? '\n' : '') + read.text;
        // A line too long for a page comes back as an empty page whose `next` does not move: the text ends before that line.
        offset = read.next !== null && read.next > offset ? read.next : null;
      }
      texts.set(path, text?.slice(0, MAX_LETTERS) ?? null);
    }
    return texts;
  } catch (e) {
    signal.throwIfAborted();
    if (bound.aborted) throw new Error('context folders: timed out');
    if (e instanceof UsageError || (e as { code?: unknown })?.code === 'ENOENT') throw new ReportsNotStarted(e);
    throw new Error('context folders: read failed'); // its own words may hold a path
  }
}
