import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { MCP_FEATURES, parseCommand, TOOL_CALLS_DEFAULT, type AddServer, type ChatSource, type McpFeature, type McpServerView, type McpTest, type PatchServer, type DeleteServer, type ProbeBody, type ReportsFolder } from '@jh/shared';
import { and, eq } from 'drizzle-orm';
import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, sep } from 'node:path';
import type { Config } from '../config';
import type { DbHandle } from '../db/db';
import { mcpServers, profile } from '../db/schema';
import { DB } from '../db/tokens';
import { probe, reportsEnv, safeToolName, type ProbeResult } from './probe';
import { prefixedInclude, probeArgv, reportsArgv, reportsConfig, rootName, type ReportsCfg, folderKey } from './reports-config';

export const AI_TOOLS_OPTS = Symbol('AI_TOOLS_OPTS');
/** `cfg` is read on every call, `home` holds `~/reports`, `path` is the PATH `reports-mcp` is looked up on. */
export type AiToolsOpts = { cfg: Pick<Config, 'allowCustomMcp'>; home: string; path: string };

const changed = () => new ConflictException('This server changed elsewhere. Reload and try again.');
const OFF = 'Custom MCP servers are turned off on this server.';
const log = new Logger('ai-tools'); // ids, flags and times only: never an argv, a tail or a tool name

type Row = typeof mcpServers.$inferSelect;

const bad = (m: string) => new BadRequestException(m);
const reportsRootOf = (home: string): string => {
  const p = join(home, 'reports');
  try { return realpathSync(p); } catch { return p; }
};
const isDir = (p: string) => { try { return statSync(p).isDirectory(); } catch { return false; } };

/** The real path of a directory that may be shared, or a 400 saying why not (the message names the folder). Every folder, ~/reports included, must be inside home (not home itself) with no dot or node_modules segment; ~/reports is then always allowed, any other folder only while custom servers are on. */
function checkRoot(cfg: Pick<Config, 'allowCustomMcp'>, home: string, root: string): string {
  const bad = (m: string) => new BadRequestException(`${root}: ${m}`);
  let real: string;
  try { real = realpathSync(root); } catch { throw bad('That folder does not exist.'); }
  if (!isDir(real)) throw bad('That is not a folder.');
  const reports = reportsRootOf(home);
  const h = realpathSync(home);
  if (real === h) throw bad('The folder must be inside your home folder, not your home folder itself.');
  if (real.split(sep).some((s) => s.startsWith('.') || s === 'node_modules')) throw bad('A hidden folder or node_modules cannot be a report folder.');
  if (!real.startsWith(h + sep)) throw bad('The folder must be inside your home folder.');
  if (!cfg.allowCustomMcp && real !== reports) throw bad(`The folder must be ${reports}. Set JOB_HUNT_ALLOW_CUSTOM_MCP=1 in the service to allow other folders.`);
  return real;
}
/** Why a stored root may not start, naming it: it fails the rule it was added under (anything unreadable fails), or it is no longer its own real path (reports-mcp refuses a non-real --dir). Undefined when it passes. */
function rootProblem(cfg: Pick<Config, 'allowCustomMcp'>, home: string, root: string): string | undefined {
  try { return checkRoot(cfg, home, root) === root ? undefined : `${root}: That folder has moved. Remove it and add it again.`; } catch (e) { return (e as Error).message; }
}
/** Why a stored Reports row may not start: its first refused root, named. Undefined when every root passes. */
const refusedRoot = (cfg: Pick<Config, 'allowCustomMcp'>, home: string, c: ReportsCfg): string | undefined => c.roots.map(({ root }) => rootProblem(cfg, home, root)).find((m) => m !== undefined);
/** True when the list a screen rendered (roots, includes, order) is no longer the stored one. */
const staleBase = (c: ReportsCfg, base: PatchServer['base']) => JSON.stringify(c.roots.map(({ root, include }) => ({ root, include }))) !== JSON.stringify(base);
/** The list-wide rule, over every root dead or alive: none contains or sits inside another. A live root is its real path; a dead one (missing, refused, moved) is only its stored string, never what a symlink at that path points to. 400 naming the inner one. */
function overlap(roots: string[]): void {
  roots.forEach((a, i) => roots.forEach((b, j) => {
    if (i !== j && a.startsWith(b + sep)) throw bad(`${a}: That folder sits inside ${b}.`);
  }));
}
const toolsOf = (test: McpTest | null) => (test?.tools ?? []).flatMap((t) => safeToolName(t) ?? []);

/** Every row that ticks a feature, in id order, with its key and why it is not in use (none: in use). The one place the use rule lives. */
function tickedRows(handle: DbHandle, cfg: Pick<Config, 'allowCustomMcp'>, feature: McpFeature, home: string) {
  return handle.db.select().from(mcpServers).orderBy(mcpServers.id).all().flatMap((r) => {
    if (!(JSON.parse(r.featuresJson) as string[]).includes(feature)) return [];
    const test = JSON.parse(r.testJson ?? 'null') as McpTest | null;
    const c = r.kind === 'reports' ? reportsConfig(r.configJson) : null;
    const why: ChatSource['why'] = !r.enabled ? 'off' : r.kind === 'custom' && !cfg.allowCustomMcp ? 'custom-off' : c && refusedRoot(cfg, home, c) !== undefined ? 'refused' : test?.ok === false ? 'test-failed' : undefined;
    return [{ r, test, c, why, key: r.kind === 'reports' ? 'reports' : `s${r.id}` }];
  });
}

/** The user's limit on tool calls per answer (Settings): the one profile row. */
const callsOf = (handle: DbHandle): number => handle.db.select({ n: profile.toolCalls }).from(profile).get()?.n ?? TOOL_CALLS_DEFAULT;

export type ReportsLink = { roots: { root: string; include: string[] }[]; argv: (folders: string[]) => string[] };

/** The enabled Reports row, for reading its reports outside any AI call, so features are not asked: the roots that still pass the launch rule, and the command that serves the folders named (keys `<root name>/<folder>`; only ticked ones are served). Null when nothing may be read. */
export function reportsLink(handle: DbHandle, cfg: Pick<Config, 'allowCustomMcp'>, home: string): ReportsLink | null {
  const row = handle.db.select().from(mcpServers).where(and(eq(mcpServers.kind, 'reports'), eq(mcpServers.enabled, true))).get();
  if (!row) return null;
  const c = reportsConfig(row.configJson);
  const roots = c.roots.filter((r) => rootProblem(cfg, home, r.root) === undefined).map(({ root, include }) => ({ root, include }));
  if (!roots.length) return null;
  const argv = (folders: string[]) => reportsArgv({ bin: c.bin, roots: roots.map((r) => ({ root: r.root, include: r.include.filter((f) => folders.includes(folderKey(r.root, f))) })) }, 10_000);
  return { roots, argv };
}

/** The servers a feature may use, read from the table on every call. Custom rows only while the flag is on. */
export function enabledFor(handle: DbHandle, cfg: Pick<Config, 'allowCustomMcp'>, feature: McpFeature, home = homedir()) {
  const calls = callsOf(handle);
  return tickedRows(handle, cfg, feature, home).flatMap(({ r, test, c, why, key }) => (why ? [] : [{
    key, name: r.name, include: c ? prefixedInclude(c) : [], calls,
    ...launchOf(r, calls),
    tools: toolsOf(test),
  }]));
}

/** Every server a feature ticks, in id order, with why a ticked one is not in use. */
export function tickedFor(handle: DbHandle, cfg: Pick<Config, 'allowCustomMcp'>, feature: McpFeature, home = homedir()): ChatSource[] {
  return tickedRows(handle, cfg, feature, home).map(({ r, test, c, why, key }) => ({
    key, name: r.name,
    scope: c ? prefixedInclude(c) : toolsOf(test),
    ...(c && { roots: c.roots.map((x) => rootName(x.root)) }),
    ...(why && { why }),
  }));
}

@Injectable()
export class AiToolsService {
  constructor(
    @Inject(DB) private readonly handle: DbHandle,
    @Inject(AI_TOOLS_OPTS) private readonly opts: AiToolsOpts,
  ) {}

  private get customAllowed() { return this.opts.cfg.allowCustomMcp; }
  private requireCustom() { if (!this.customAllowed) throw new ForbiddenException(OFF); } // a server setting, not the request's fault

  list() {
    return { servers: this.handle.db.select().from(mcpServers).orderBy(mcpServers.id).all().map((r) => view(r, this.opts, callsOf(this.handle))), customAllowed: this.customAllowed, reportsRoot: reportsRootOf(this.opts.home) };
  }

  async dryRun(body: ProbeBody) {
    const root = checkRoot(this.opts.cfg, this.opts.home, body.root);
    const r = await probe(probeArgv(this.reportsBin(), [root]), reportsEnv(), { roots: [rootName(root)] });
    return { ...r, name: rootName(root), folders: r.folders?.[0] };
  }

  async add(body: AddServer): Promise<McpServerView> {
    const base = { name: body.name, createdAt: new Date() };
    let row: Omit<typeof mcpServers.$inferInsert, 'testJson'>;
    let r: ProbeResult;
    if (body.kind === 'custom') {
      let argv: string[];
      ({ argv, r } = await this.probeCustom(body.command));
      row = { ...base, kind: 'custom', configJson: JSON.stringify({ argv }), featuresJson: '[]' };
    } else {
      const bin = this.reportsBin();
      const root = checkRoot(this.opts.cfg, this.opts.home, body.root);
      r = await this.probeReports(bin, [root]);
      const folders = r.folders?.[0] ?? [];
      const include = checkInclude(body.root, body.include, folders); // the folder as typed
      row = { ...base, kind: 'reports', configJson: JSON.stringify({ bin, roots: [{ root, include, folders }] } satisfies ReportsCfg), featuresJson: JSON.stringify(['chat']) };
    }
    try {
      const { id } = this.handle.db.insert(mcpServers).values({ ...row, testJson: JSON.stringify(testOf(r)) }).returning({ id: mcpServers.id }).get();
      log.log(`added id=${id} ok=${r.ok} ms=${r.ms}`);
      return view(this.row(id), this.opts, callsOf(this.handle));
    } catch (e) {
      if ((e as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE') throw new ConflictException('Reports is already added.');
      throw e;
    }
  }

  async patch(id: number, body: PatchServer): Promise<McpServerView> {
    const row = this.row(id);
    if (row.kind === 'custom') this.requireCustom();
    if (row.kind === 'reports' && body.command !== undefined) throw bad('A command cannot be set on Reports.');
    if (row.kind === 'custom' && body.roots !== undefined) throw bad('Only Reports has folders.');
    const set: Partial<typeof mcpServers.$inferInsert> = {};
    let patchedLog: string | undefined;
    if (body.name !== undefined) set.name = body.name;
    if (body.enabled !== undefined) set.enabled = body.enabled;
    if (body.features !== undefined) set.featuresJson = JSON.stringify([...new Set(body.features)]);
    if (body.command !== undefined) {
      const { argv, r } = await this.probeCustom(body.command);
      set.configJson = JSON.stringify({ argv });
      set.testJson = JSON.stringify(testOf(r));
    }
    if (body.roots !== undefined) {
      if (body.base === undefined) throw bad('A roots change needs base: the folder list it was made from.'); // the schema says so too
      if (!body.roots.length) throw bad('Reports needs at least one folder.'); // the schema says 1-10; never store an empty list
      const c = reportsConfig(row.configJson);
      // The list this caller rendered must still be the stored one (roots, includes, order): a tab stale before it sent cannot bring back a removed folder.
      if (staleBase(c, body.base)) throw changed();
      // A stored root that now fails its rule stays exactly as stored (it keeps showing as refused, and launch still refuses it); only the others are checked, probed and ticked.
      const dead = body.roots.map((x) => c.roots.some((s) => s.root === x.root) && rootProblem(this.opts.cfg, this.opts.home, x.root) !== undefined);
      const reals = body.roots.map((x, i) => (dead[i] ? x.root : checkRoot(this.opts.cfg, this.opts.home, x.root)));
      const names = reals.map(rootName);
      const dup = names.find((n, i) => names.indexOf(n) !== i);
      if (dup !== undefined) throw bad(`Another report folder is already named ${dup}.`);
      overlap(reals);
      const live = reals.flatMap((_, i) => (dead[i] ? [] : [i]));
      const r = live.length ? await this.probeReports(c.bin, live.map((i) => reals[i])) : undefined; // nothing to start when every root is refused
      const roots = body.roots.map((x, i) => {
        const was = c.roots.find((s) => s.root === reals[i]);
        const k = live.indexOf(i);
        return k < 0 ? was! : { root: reals[i], include: checkInclude(reals[i], x.include, r!.folders?.[k] ?? [], was?.include), folders: r!.folders?.[k] };
      });
      set.configJson = JSON.stringify({ bin: c.bin, roots } satisfies ReportsCfg);
      if (r) set.testJson = JSON.stringify(testOf(r));
      patchedLog = r ? `ok=${r.ok} ms=${r.ms}` : 'ok=false ms=0';
    }
    if (Object.keys(set).length) {
      // And again at the write: no other write may land between this request's read of the row and its update.
      const same = body.roots !== undefined ? and(eq(mcpServers.id, id), eq(mcpServers.configJson, row.configJson)) : eq(mcpServers.id, id);
      if (!this.handle.db.update(mcpServers).set(set).where(same).run().changes) this.lost(id);
      if (patchedLog) log.log(`patched id=${id} ${patchedLog}`);
    }
    return view(this.row(id), this.opts, callsOf(this.handle));
  }

  remove(id: number, { base }: DeleteServer): void {
    const row = this.row(id);
    // With a base (the last folder's trash) the row goes only while it still holds the list that screen rendered, and the delete itself is conditioned on the config read.
    if (base !== undefined) {
      if (row.kind !== 'reports') throw bad('Only Reports has folders.');
      if (staleBase(reportsConfig(row.configJson), base)) throw changed();
    }
    const same = base !== undefined ? and(eq(mcpServers.id, id), eq(mcpServers.configJson, row.configJson)) : eq(mcpServers.id, id);
    if (!this.handle.db.delete(mcpServers).where(same).run().changes) this.lost(id);
    log.log(`removed id=${id}`);
  }

  async test(id: number): Promise<McpServerView> {
    const row = this.row(id);
    if (row.kind === 'custom') this.requireCustom();
    const refused = row.kind === 'reports' ? refusedRoot(this.opts.cfg, this.opts.home, reportsConfig(row.configJson)) : undefined; // the add-time root rule, again, for every root: the flag may have gone off since
    if (refused !== undefined) { log.log(`refused id=${id}`); return view(row, this.opts, callsOf(this.handle)); } // nothing was probed: the view says why, and no stored result outlives the refusal
    const { argv, env } = launchOf(row, callsOf(this.handle));
    const r = await probe(argv, env);
    // Only while the row still holds the config this probe ran: a command saved during the probe keeps its own result.
    this.handle.db.update(mcpServers).set({ testJson: JSON.stringify(testOf(r)) }).where(and(eq(mcpServers.id, id), eq(mcpServers.configJson, row.configJson))).run();
    log.log(`tested id=${id} ok=${r.ok} ms=${r.ms}`);
    return view(this.row(id), this.opts, callsOf(this.handle));
  }

  /** A conditioned write matched nothing: 404 when the row is gone, else 409 (it changed since it was read). */
  private lost(id: number): never {
    this.row(id);
    throw changed();
  }

  private row(id: number): Row {
    const r = this.handle.db.select().from(mcpServers).where(eq(mcpServers.id, id)).get();
    if (!r) throw new NotFoundException('Server not found.');
    return r;
  }

  /** parseCommand's argv, or a 400 with its reason. The shared schemas do not run it. */
  private customArgv(command: string): string[] {
    this.requireCustom();
    const p = parseCommand(command);
    if (!p.ok) throw bad(p.reason);
    return p.argv;
  }

  /** Probes a custom command; throws a 400 with its output when it does not start. */
  private async probeCustom(command: string): Promise<{ argv: string[]; r: ProbeResult }> {
    const argv = this.customArgv(command);
    const r = await probe(argv, processEnv());
    if (!r.ok) throw failed(r);
    return { argv, r };
  }

  /** Probes Reports with every folder listed; throws a 400 with its output when it does not start. */
  private async probeReports(bin: string, roots: string[]): Promise<ProbeResult> {
    const r = await probe(probeArgv(bin, roots), reportsEnv(), { roots: roots.map(rootName) });
    if (!r.ok) throw failed(r);
    return r;
  }

  /** Absolute realpath of `reports-mcp` on the PATH; a relative or empty entry is skipped. */
  private reportsBin(): string {
    for (const dir of this.opts.path.split(':')) {
      if (!isAbsolute(dir)) continue;
      try {
        const p = realpathSync(join(dir, 'reports-mcp'));
        accessSync(p, constants.X_OK);
        if (statSync(p).isFile()) return p;
      } catch { /* not here */ }
    }
    throw new ServiceUnavailableException('reports-mcp is not installed (it was not found on the PATH).'); // this machine's setup, not what was typed
  }
}

/** What a stored row runs: its argv and the env it gets. */
function launchOf(row: Row, calls: number): { argv: string[]; env: Record<string, string> } {
  return row.kind === 'reports' ? { argv: reportsArgv(reportsConfig(row.configJson), calls), env: reportsEnv() } : { argv: (JSON.parse(row.configJson) as { argv: string[] }).argv, env: processEnv() };
}
const processEnv = () => Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)) as Record<string, string>;
const failed = (r: ProbeResult) => new BadRequestException({ message: 'The server did not start.', tail: r.tail });
const testOf = (r: ProbeResult): McpTest => ({ at: Date.now(), ok: r.ok, ms: r.ms, tools: r.tools, tail: r.tail });

/**
 * Every entry must be a probed folder (so never empty and never holds a comma, which `--include` reads as a separator).
 * A name already in `stored` that the probe no longer lists (renamed, emptied) is dropped; any other unknown name is refused.
 */
function checkInclude(root: string, include: string[], folders: ReportsFolder[], stored: string[] = []): string[] {
  const names = new Set(folders.map((f) => f.name).filter((n) => !n.includes(',')));
  const kept: string[] = [];
  for (const i of include) {
    if (names.has(i)) kept.push(i);
    else if (!stored.includes(i)) throw new ConflictException(`${root}: Not a folder in your reports: ${JSON.stringify(i)}`); // a pick gone stale against the root's listing, not a refusal of the typed path
  }
  return [...new Set(kept)];
}

/** A Reports row with a root refused at launch shows a failed test naming it, computed here and never stored: the chip says "Not starting" for the reason the launch rule gives. */
function view(r: Row, { cfg, home }: AiToolsOpts, calls: number): McpServerView {
  const stored = r.testJson ? (JSON.parse(r.testJson) as McpTest) : null;
  const base = { id: r.id, name: r.name, enabled: r.enabled, features: (JSON.parse(r.featuresJson) as string[]).filter((f): f is McpFeature => MCP_FEATURES.some((x) => x.id === f)), test: stored };
  if (r.kind !== 'reports') return { ...base, kind: 'custom', argv: (JSON.parse(r.configJson) as { argv: string[] }).argv };
  const c = reportsConfig(r.configJson);
  const roots = c.roots.map((x) => ({ name: rootName(x.root), ...x, refused: rootProblem(cfg, home, x.root) }));
  const refused = roots.find((x) => x.refused !== undefined)?.refused;
  return { ...base, test: refused === undefined ? stored : { at: Date.now(), ok: false, ms: 0, tools: [], tail: refused, refused: true }, kind: 'reports', roots, argv: reportsArgv(c, calls) };
}
