import type { ClaudeCodeSettings } from 'ai-sdk-provider-claude-code';
import { realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ContextFolders, FolderSession, type FolderUse, isFileName, nameOf, whyNot } from './context-folders';

/** Claude's own file tools, answered by the app: no such call reaches a file. */
export const FOLDER_TOOLS = ['Read', 'Grep'];
/** What a refusal starts with, for the chat's trace. */
export const REFUSED = 'JH-FOLDERS ';
const STAND_IN = 'no-answer.txt';
/** The CLI gives the AI only the start of a longer Grep answer (its limit is 20,000 letters), and keeps the rest in a file of its own. */
const MAX_GREP = 18_000;

type Matchers = NonNullable<NonNullable<ClaudeCodeSettings['hooks']>['PreToolUse']>;
type Input = { tool_name: string; tool_use_id: string; tool_input?: Record<string, unknown> };

/** A search's answer in few enough letters: every match and `next` stay, the shown part of each line gets shorter. */
function fitted(found: Awaited<ReturnType<FolderSession['search']>>): string {
  for (const max of [300, 200, 100, 40, 0]) {
    const text = JSON.stringify({ ...found, matches: found.matches.map((m) => ({ ...m, text: m.text.slice(0, max) })) });
    if (text.length <= MAX_GREP) return text;
  }
  throw new Error('search covers too many long names: search in one folder, or for rarer words');
}

const whole = (v: unknown): number | undefined => (v === undefined || v === null || v === '' ? undefined : Number(v));

/**
 * The hooks that answer `Read` and `Grep` from the context folders, for one answer.
 *
 * Before a call: the folders answer it (or it is refused), and its input is swapped for a stand-in file that holds nothing. After it:
 * the tool's output is swapped for the folders' answer. So the AI gets a redacted answer or none. If a hook is lost the call fails
 * closed: these tools are not in `allowedTools`, so without the first one the CLI refuses all but its empty work folder, and
 * without the second the AI reads the stand-in.
 */
export function folderHooks(folders: ContextFolders, calls: number, workFolder: string, use?: FolderUse): Record<'PreToolUse' | 'PostToolUse', Matchers> {
  const cwd = realpathSync(workFolder); // the CLI names files by the real path, also when the data folder is a link
  const session = new FolderSession(folders, calls, use);
  const answers = new Map<string, string>();
  const standIn = join(cwd, STAND_IN);
  writeFileSync(standIn, 'The context folders gave no answer.\n');
  const matcher = `^(${FOLDER_TOOLS.join('|')})$`;

  const answer = async (tool: string, i: Record<string, unknown>): Promise<string> => {
    if (tool === 'Grep') return fitted(await session.search(String(i.pattern ?? ''), nameOf(i.path, cwd), whole(i.offset)));
    const name = nameOf(i.file_path, cwd);
    return JSON.stringify(await (isFileName(name) ? session.read(name, whole(i.offset), whole(i.limit)) : session.list(name, whole(i.offset))));
  };
  const before = async (input: unknown) => {
    const { tool_name, tool_use_id, tool_input = {} } = input as Input;
    try {
      answers.set(tool_use_id, await answer(tool_name, tool_input));
    } catch (e) {
      return { hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision: 'deny' as const, permissionDecisionReason: REFUSED + whyNot(e) } };
    }
    return { hookSpecificOutput: {
      hookEventName: 'PreToolUse' as const, permissionDecision: 'allow' as const,
      updatedInput: tool_name === 'Grep' ? { pattern: 'no answer', path: standIn, output_mode: 'content' } : { file_path: standIn },
    } };
  };
  const after = async (input: unknown) => {
    const { tool_name, tool_use_id } = input as Input;
    const text = answers.get(tool_use_id);
    if (text === undefined) return {}; // the stand-in's own text stays
    answers.delete(tool_use_id);
    return { hookSpecificOutput: {
      hookEventName: 'PostToolUse' as const,
      updatedToolOutput: tool_name === 'Grep' ? { mode: 'content', numFiles: 0, filenames: [], content: text, numLines: 1 }
        : { type: 'text', file: { filePath: standIn, content: text, numLines: 1, startLine: 1, totalLines: 1 } },
    } };
  };
  return { PreToolUse: [{ matcher, hooks: [before] }], PostToolUse: [{ matcher, hooks: [after] }] };
}
