import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { parseCommand, type AddServer, type ChatSource, type McpFeature, type McpServerView, type McpTest, type PatchServer, type ProbeBody, type ReportsFolder } from '@jh/shared';
import { and, eq } from 'drizzle-orm';
import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, sep } from 'node:path';
import type { Config } from '../config';
import type { DbHandle } from '../db/db';
import { mcpServers } from '../db/schema';
import { DB } from '../db/tokens';
import { probe, reportsEnv, safeToolName, type ProbeResult } from './probe';

export const AI_TOOLS_OPTS = Symbol('AI_TOOLS_OPTS');
/** `cfg` is read on every call, `home` holds `~/reports`, `path` is the PATH `reports-mcp` is looked up on. */
export type AiToolsOpts = { cfg: Pick<Config, 'allowCustomMcp'>; home: string; path: string };

const OFF = 'Custom MCP servers are turned off on this server.';
const ESSAY_CALLS = 8;
const log = new Logger('ai-tools'); // ids, flags and times only: never an argv, a tail or a tool name

type Row = typeof mcpServers.$inferSelect;
type ReportsCfg = { bin: string; root: string; include: string[]; folders?: ReportsFolder[] };

const bad = (m: string) => new BadRequestException(m);
/** The argv a Reports probe runs: every folder, and room for the folder walk. */
const probeArgv = (bin: string, root: string): string[] => [bin, `--root=${root}`, '--all', '--max-calls=1000'];
const reportsArgv = (c: ReportsCfg): string[] => [c.bin, `--root=${c.root}`, `--include=${c.include.join(',')}`, `--max-calls=${ESSAY_CALLS}`];
/** The root rule, positively: with custom servers on any directory under home; off, only ~/reports itself. Anything unreadable is refused. */
function rootAllowed(cfg: Pick<Config, 'allowCustomMcp'>, home: string, root: string): boolean {
  if (cfg.allowCustomMcp) return true;
  try { return realpathSync(root) === realpathSync(join(home, 'reports')); } catch { return false; }
}
const toolsOf = (test: McpTest | null) => (test?.tools ?? []).flatMap((t) => safeToolName(t) ?? []);
const isDir = (p: string) => { try { return statSync(p).isDirectory(); } catch { return false; } };

/** Every row that ticks a feature, in id order, with its key and why it is not in use (none: in use). The one place the use rule lives. */
function tickedRows(handle: DbHandle, cfg: Pick<Config, 'allowCustomMcp'>, feature: McpFeature, home: string) {
  return handle.db.select().from(mcpServers).orderBy(mcpServers.id).all().flatMap((r) => {
    if (!(JSON.parse(r.featuresJson) as string[]).includes(feature)) return [];
    const test = JSON.parse(r.testJson ?? 'null') as McpTest | null;
    const c = JSON.parse(r.configJson) as ReportsCfg;
    const why: ChatSource['why'] = !r.enabled ? 'off' : r.kind === 'custom' && !cfg.allowCustomMcp ? 'custom-off' : test?.ok === false || (r.kind !== 'custom' && !rootAllowed(cfg, home, c.root)) ? 'test-failed' : undefined;
    return [{ r, test, c, why, key: r.kind === 'reports' ? 'reports' : `s${r.id}` }];
  });
}

/** The servers a feature may use, read from the table on every call. Custom rows only while the flag is on. */
export function enabledFor(handle: DbHandle, cfg: Pick<Config, 'allowCustomMcp'>, feature: McpFeature, home = homedir()) {
  return tickedRows(handle, cfg, feature, home).flatMap(({ r, test, c, why, key }) => (why ? [] : [{
    key, name: r.name, include: r.kind === 'reports' ? c.include : [],
    ...launchOf(r),
    tools: toolsOf(test),
  }]));
}

/** Every server a feature ticks, in id order, with why a ticked one is not in use. */
export function tickedFor(handle: DbHandle, cfg: Pick<Config, 'allowCustomMcp'>, feature: McpFeature, home = homedir()): ChatSource[] {
  return tickedRows(handle, cfg, feature, home).map(({ r, test, c, why, key }) => ({
    key, name: r.name,
    scope: r.kind === 'reports' ? c.include : toolsOf(test),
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
  private requireCustom() { if (!this.customAllowed) throw bad(OFF); }

  list() {
    return { servers: this.handle.db.select().from(mcpServers).orderBy(mcpServers.id).all().map(view), customAllowed: this.customAllowed, reportsRoot: this.reportsRoot() };
  }

  async dryRun(body: ProbeBody) {
    return probe(probeArgv(this.reportsBin(), this.checkRoot(body.root)), reportsEnv(), { folders: true });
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
      const root = this.checkRoot(body.root);
      r = await this.probeReports(bin, root);
      const include = checkInclude(body.include, r.folders ?? []);
      row = { ...base, kind: 'reports', configJson: JSON.stringify({ bin, root, include, folders: r.folders } satisfies ReportsCfg), featuresJson: JSON.stringify(['essay']) };
    }
    try {
      const { id } = this.handle.db.insert(mcpServers).values({ ...row, testJson: JSON.stringify(testOf(r)) }).returning({ id: mcpServers.id }).get();
      log.log(`added id=${id} ok=${r.ok} ms=${r.ms}`);
      return view(this.row(id));
    } catch (e) {
      if ((e as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE') throw new ConflictException('Reports is already added.');
      throw e;
    }
  }

  async patch(id: number, body: PatchServer): Promise<McpServerView> {
    const row = this.row(id);
    if (row.kind === 'custom') this.requireCustom();
    if (row.kind === 'reports' && body.command !== undefined) throw bad('A command cannot be set on Reports.');
    if (row.kind === 'custom' && body.include !== undefined) throw bad('Only Reports has folders.');
    const set: Partial<typeof mcpServers.$inferInsert> = {};
    if (body.name !== undefined) set.name = body.name;
    if (body.enabled !== undefined) set.enabled = body.enabled;
    if (body.features !== undefined) set.featuresJson = JSON.stringify([...new Set(body.features)]);
    if (body.command !== undefined) {
      const { argv, r } = await this.probeCustom(body.command);
      set.configJson = JSON.stringify({ argv });
      set.testJson = JSON.stringify(testOf(r));
    }
    if (body.include !== undefined) {
      const c = JSON.parse(row.configJson) as ReportsCfg;
      const root = this.checkRoot(c.root);
      const r = await this.probeReports(c.bin, root);
      set.configJson = JSON.stringify({ ...c, root, include: checkInclude(body.include, r.folders ?? [], c.include), folders: r.folders });
      set.testJson = JSON.stringify(testOf(r));
    }
    if (Object.keys(set).length) this.handle.db.update(mcpServers).set(set).where(eq(mcpServers.id, id)).run();
    return view(this.row(id));
  }

  remove(id: number): void {
    if (!this.handle.db.delete(mcpServers).where(eq(mcpServers.id, id)).run().changes) throw new NotFoundException('Server not found.');
    log.log(`removed id=${id}`);
  }

  async test(id: number): Promise<McpServerView> {
    const row = this.row(id);
    if (row.kind === 'custom') this.requireCustom();
    const c = JSON.parse(row.configJson) as ReportsCfg & { argv: string[] };
    if (row.kind === 'reports') this.checkRoot(c.root); // the add-time root rule, again: the flag may have gone off since
    const { argv, env } = launchOf(row);
    const r = await probe(argv, env);
    // Only while the row still holds the config this probe ran: a command saved during the probe keeps its own result.
    this.handle.db.update(mcpServers).set({ testJson: JSON.stringify(testOf(r)) }).where(and(eq(mcpServers.id, id), eq(mcpServers.configJson, row.configJson))).run();
    log.log(`tested id=${id} ok=${r.ok} ms=${r.ms}`);
    return view(this.row(id));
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
  private async probeReports(bin: string, root: string): Promise<ProbeResult> {
    const r = await probe(probeArgv(bin, root), reportsEnv(), { folders: true });
    if (!r.ok) throw failed(r);
    return r;
  }

  private reportsRoot(): string {
    const p = join(this.opts.home, 'reports');
    try { return realpathSync(p); } catch { return p; }
  }

  /** The real path of a directory the operator may share: ~/reports, or any directory under $HOME when custom servers are on. */
  private checkRoot(root: string): string {
    let real: string;
    try { real = realpathSync(root); } catch { throw bad('That folder does not exist.'); }
    if (!isDir(real)) throw bad('That is not a folder.');
    if (this.customAllowed) {
      const home = realpathSync(this.opts.home);
      if (real !== home && !real.startsWith(home + sep)) throw bad('The folder must be inside your home folder.');
    } else if (real !== this.reportsRoot()) throw bad(`The folder must be ${this.reportsRoot()}.`);
    return real;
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
    throw bad('reports-mcp is not installed (it was not found on the PATH).');
  }
}

/** What a stored row runs: its argv and the env it gets. */
function launchOf(row: Row): { argv: string[]; env: Record<string, string> } {
  const c = JSON.parse(row.configJson) as ReportsCfg & { argv: string[] };
  return row.kind === 'reports' ? { argv: reportsArgv(c), env: reportsEnv() } : { argv: c.argv, env: processEnv() };
}
const processEnv = () => Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)) as Record<string, string>;
const failed = (r: ProbeResult) => new BadRequestException({ message: 'The server did not start.', tail: r.tail });
const testOf = (r: ProbeResult): McpTest => ({ at: Date.now(), ok: r.ok, ms: r.ms, tools: r.tools, tail: r.tail });

/**
 * Every entry must be a probed folder (so never empty and never holds a comma, which `--include` reads as a separator).
 * A name already in `stored` that the probe no longer lists (renamed, emptied) is dropped; any other unknown name is refused.
 */
function checkInclude(include: string[], folders: ReportsFolder[], stored: string[] = []): string[] {
  const names = new Set(folders.map((f) => f.name).filter((n) => !n.includes(',')));
  const kept: string[] = [];
  for (const i of include) {
    if (names.has(i)) kept.push(i);
    else if (!stored.includes(i)) throw bad(`Not a folder in your reports: ${JSON.stringify(i)}`);
  }
  return [...new Set(kept)];
}

function view(r: Row): McpServerView {
  const c = JSON.parse(r.configJson) as Partial<ReportsCfg> & { argv?: string[] };
  const base = { id: r.id, name: r.name, enabled: r.enabled, features: JSON.parse(r.featuresJson) as McpFeature[], test: r.testJson ? (JSON.parse(r.testJson) as McpTest) : null };
  return r.kind === 'reports' ? { ...base, kind: 'reports', root: c.root, include: c.include, folders: c.folders, argv: reportsArgv(c as ReportsCfg) } : { ...base, kind: 'custom', argv: c.argv };
}
