import { z } from 'zod';

/** What the user calls the folders the AI may read. Stored as kind `reports`. */
export const CONTEXT_FOLDERS = 'Context folders';

export const MCP_FEATURES = [
  { id: 'chat', label: 'Chat', description: 'Answers about a job can draw on the sources switched on here, and on a web search when the post and research do not answer. Each answer lists the calls it made.' },
  { id: 'essay', label: 'Essays', description: 'Drafts can use your files. You approve those first.' },
  { id: 'resume', label: 'Resume maker', description: 'Finds facts in your files. You add them to My career.' },
] as const;
export type McpFeature = (typeof MCP_FEATURES)[number]['id'];
const FEATURE_IDS = MCP_FEATURES.map((f) => f.id) as [McpFeature, ...McpFeature[]];
/** These use the context folders and no other tool: what they write is the person's own, and the app knows which files it came from. */
export const foldersOnly = (f: McpFeature): boolean => f !== 'chat';

/** `refused`: the server was not started because a stored folder fails the folder rules (computed for the view, never stored). */
export type McpTest = { at: number; ok: boolean; ms: number; tools: string[]; tail: string; refused?: true };
export type McpServerView = {
  id: number;
  name: string;
  kind: 'reports' | 'custom';
  enabled: boolean;
  features: McpFeature[];
  roots?: ReportsRootView[];
  argv?: string[];
  test: McpTest | null;
};
export type ReportsFolder = { name: string; files: number };
/** `refused`: why this stored folder may not start (computed for the view, never stored). */
export type ReportsRootView = { name: string; root: string; include: string[]; folders?: ReportsFolder[]; refused?: string };

const name = z.string().trim().min(1).max(80);
const command = z.string().max(2000);
const root = z.string().min(1).max(1000);
const include = z.array(z.string().max(500)).max(200);

const reportsRoot = z.strictObject({ root, include });

export const AddServer = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('reports'), name, root, include }),
  z.strictObject({ kind: z.literal('custom'), name, command }),
]);
export type AddServer = z.infer<typeof AddServer>;

/** `base` is the roots list the caller rendered; the server saves `roots` only while the stored list is still that one. It travels with `roots`, never alone. */
export const PatchServer = z.strictObject({
  name: name.optional(),
  enabled: z.boolean().optional(),
  features: z.array(z.enum(FEATURE_IDS)).optional(),
  roots: z.array(reportsRoot).min(1).max(10).optional(),
  base: z.array(reportsRoot).max(10).optional(),
  command: command.optional(),
}).refine((b) => (b.roots === undefined) === (b.base === undefined), { message: 'roots and base are sent together', path: ['base'] });
export type PatchServer = z.infer<typeof PatchServer>;

/** A remove sent from a screen showing the server's folders carries `base`, the list it rendered; the server is removed only while that is still the stored list. */
export const DeleteServer = z.strictObject({ base: z.array(reportsRoot).max(10).optional() });
export type DeleteServer = z.infer<typeof DeleteServer>;

export const ProbeBody = z.strictObject({ kind: z.literal('reports'), root });
export type ProbeBody = z.infer<typeof ProbeBody>;

// Named refusals: a listed character gets its own reason. Everything else is judged by ALLOWED below.
const SHELL = new Set('$`;|&<>(){}*?!#\\');
// C0, DEL, C1, and bidi embeddings/isolates (U+202A-202E, U+2066-2069).
const HIDDEN = /[\p{Cc}‪-‮⁦-⁩]/u;
// Positive set: letters, marks, digits and the punctuation paths and flags need. A space is allowed only inside quotes.
const ALLOWED = /^[\p{L}\p{M}\p{N}\-_./:@=+,%^[\]~]$/u;

export type ParsedCommand = { ok: true; argv: string[] } | { ok: false; reason: string };

/** Command text to argv without a shell. The API spawns this argv, so the whole text is checked before it is split. */
export function parseCommand(text: string): ParsedCommand {
  const no = (reason: string): ParsedCommand => ({ ok: false, reason });
  if (!text.trim()) return no('Enter a command.');
  if (HIDDEN.test(text)) return no('Control and hidden characters are not allowed.');
  for (const ch of text) if (SHELL.has(ch)) return no(`Shell syntax is not allowed: "${ch}"`);
  const chars = [...text];
  const argv: string[] = [];
  let i = 0;
  while (i < chars.length) {
    if (chars[i] === ' ') { i++; continue; }
    let tok = '';
    const q = chars[i];
    if (q === "'" || q === '"') {
      const end = chars.indexOf(q, i + 1);
      if (end < 0) return no(`Unbalanced quote: ${q}`);
      if (end + 1 < chars.length && chars[end + 1] !== ' ') return no(`A quote must cover a whole word: ${q}`);
      tok = chars.slice(i + 1, end).join('');
      i = end + 1;
      if (!tok) return no('Empty argument.');
      // Inside quotes a space is data; every other character still has to be in the allowed set (a quote inside quotes is not).
      for (const ch of tok) if (ch !== ' ' && !ALLOWED.test(ch)) return no(`Character not allowed: "${ch}"`);
    } else {
      const start = i;
      while (i < chars.length && chars[i] !== ' ') i++;
      tok = chars.slice(start, i).join('');
      for (const ch of tok) {
        if (ch === "'" || ch === '"') return no(`A quote must cover a whole word: ${ch}`);
        if (!ALLOWED.test(ch)) return no(`Character not allowed: "${ch}"`);
      }
    }
    if (tok.startsWith('~')) return no('"~" is not expanded; write the full path.');
    argv.push(tok);
  }
  return { ok: true, argv };
}
