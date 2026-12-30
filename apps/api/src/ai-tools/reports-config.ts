import type { ReportsFolder, ReportsRootView } from '@jh/shared';
import { basename } from 'node:path';

type ReportsRoot = Omit<ReportsRootView, 'name'>;
export type ReportsCfg = { bin: string; roots: ReportsRoot[] };

/** The one reader of a Reports row's config_json: an old `{bin, root, include, folders}` row reads as one root. Only `bin` and `roots` come out. */
export function reportsConfig(json: string): ReportsCfg {
  const c = JSON.parse(json) as { bin: string; roots?: ReportsRoot[]; root: string; include: string[]; folders?: ReportsFolder[] };
  return { bin: c.bin, roots: c.roots ?? [{ root: c.root, include: c.include, folders: c.folders }] };
}

/** The name reports-mcp gives a root: its folder name. */
export const rootName = (root: string): string => basename(root);
/** How reports-mcp names a folder of a root. */
export const folderKey = (root: string, folder: string): string => `${rootName(root)}/${folder}`;

/** Bare include entries become `<root name>/<folder>`, the form reports-mcp reads. Only the way out: rows store bare names. */
export const prefixedInclude = (c: ReportsCfg): string[] => c.roots.flatMap((r) => r.include.map((f) => folderKey(r.root, f)));

const dirs = (roots: string[]) => roots.map((r) => `--dir=${r}`);
export const reportsArgv = (c: ReportsCfg, maxCalls: number): string[] => [c.bin, ...dirs(c.roots.map((r) => r.root)), `--include=${prefixedInclude(c).join(',')}`, `--max-calls=${maxCalls}`];
/** The argv a Reports probe runs: every folder, and room for the folder walk. */
export const probeArgv = (bin: string, roots: string[]): string[] => [bin, ...dirs(roots), '--all', '--max-calls=1000'];
