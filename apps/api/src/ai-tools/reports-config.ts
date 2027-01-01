import type { ReportsFolder, ReportsRootView } from '@jh/shared';
import { folderKey } from '../context-folders/context-folders';

type ReportsRoot = Omit<ReportsRootView, 'name'>;
/** `bin`: the command of the separate server the folders had before, kept where it is stored so an older release still works on the row. */
export type ReportsCfg = { bin?: string; roots: ReportsRoot[] };

/** The one reader of the context folders row's config_json: an old `{bin, root, include, folders}` row reads as one root. Only `bin` and `roots` come out. */
export function reportsConfig(json: string): ReportsCfg {
  const c = JSON.parse(json) as { bin?: string; roots?: ReportsRoot[]; root: string; include: string[]; folders?: ReportsFolder[] };
  return { ...(c.bin !== undefined && { bin: c.bin }), roots: c.roots ?? [{ root: c.root, include: c.include, folders: c.folders }] };
}

/** The ticked folders as the AI names them, `<root name>/<folder>`. Rows store bare names. */
export const prefixedInclude = (c: ReportsCfg): string[] => c.roots.flatMap((r) => r.include.map((f) => folderKey(r.root, f)));
