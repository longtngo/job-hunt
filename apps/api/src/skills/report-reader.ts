import { cleanNames, effectiveSkills, errorMessage, prompts, ReportSkillsCall, skillKey } from '@jh/shared';
import { ConflictException, Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { desc, eq } from 'drizzle-orm';
import { AI_PAUSE, classify } from '../ai/classify';
import type { Models } from '../ai/models';
import { TIMEOUT_MS } from '../ai/tasks';
import { AI_TOOLS_OPTS, reportsLink, type AiToolsOpts, type ReportsLink } from '../ai-tools/ai-tools.service';
import { folderKey } from '../context-folders/context-folders';
import type { DbHandle } from '../db/db';
import { reportFiles, reportScan } from '../db/schema';
import { DB } from '../db/tokens';
import { CLOCK } from '../jobs/jobs.service';
import { AI_MODELS } from '../pipeline/pipeline.module';
import { PipelineService } from '../pipeline/pipeline.service';
import { ReportFiles, stillScanned, type ReportFile, type ReportScan } from './report-files';
import { readTexts, ReportsNotStarted } from './report-text';
import { bounded, failure } from './skills.service';
import { readSettings } from './state';

type Row = typeof reportFiles.$inferSelect;
/** The paths that hold one text: it is read and sent once. */
type Group = ReportFile[];

const BATCH_FILES = 10;
const BATCH_BYTES = 160_000;
const NOT_STARTED = 'Your context folders could not be opened.';
const SOME_FAILED = 'Some files could not be read.';
const BROKEN = 'Your context folders could not be read.';

/** What a run would do with the ticked files: the fresh ones, those that need no AI, and the rest in batches, one group per text.
 * `again`: the rows that are tried once more, after the fresh files. */
export function planReports(files: ReportFile[], rows: Pick<Row, 'path' | 'hash' | 'how' | 'skillsJson'>[], again: Row['how'][]) {
  const byPath = new Map(rows.map((r) => [r.path, r]));
  const known = new Map(rows.filter((r) => r.how === 'line' || r.how === 'ai').map((r) => [r.hash, r]));
  const fresh = files.filter((f) => byPath.get(f.path)?.hash !== f.hash);
  const retried = files.filter((f) => {
    const r = byPath.get(f.path);
    return r?.hash === f.hash && again.includes(r.how);
  });
  const free: { file: ReportFile; how: Row['how']; skillsJson: string }[] = [];
  const need = new Map<string, Group>();
  for (const file of [...fresh, ...retried]) {
    const same = known.get(file.hash);
    if (file.line) free.push({ file, how: 'line', skillsJson: JSON.stringify(file.line.map((name) => ({ name }))) });
    else if (same) free.push({ file, how: same.how, skillsJson: same.skillsJson });
    else need.set(file.hash, [...(need.get(file.hash) ?? []), file]);
  }
  const batches: Group[][] = [];
  let bytes = 0;
  for (const group of need.values()) {
    const last = batches.at(-1);
    if (last && last.length < BATCH_FILES && bytes + group[0].size <= BATCH_BYTES) last.push(group);
    else {
      batches.push([group]);
      bytes = 0;
    }
    bytes += group[0].size;
  }
  return { fresh, retried, free, batches };
}

/** The reading's one row; the defaults before the first write. */
export function readScan(handle: DbHandle) {
  const row = handle.db.select().from(reportScan).where(eq(reportScan.id, 1)).get();
  return {
    state: row?.state ?? 'idle', error: row?.error ?? null, readAt: row?.readAt ?? null,
    leftOut: JSON.parse(row?.leftOutJson ?? '[]') as string[],
  };
}

export function putScan(handle: DbHandle, set: Partial<typeof reportScan.$inferInsert>): void {
  handle.db.insert(reportScan).values({ id: 1, ...set }).onConflictDoUpdate({ target: reportScan.id, set }).run();
}

/** How a run ends early. `why`: the log's word for a failure. `keep`: the reports that failed alone get their rows. */
class Halt {
  constructor(readonly state: 'stopped' | 'failed', readonly error: string | null, readonly why?: string, readonly keep = false) {}
}

/** The end a whole run comes to from an error that is no single report's fault; null for any other. */
const halting = (e: unknown): Halt | null => {
  if (e instanceof Halt) return e;
  if (e instanceof ReportsNotStarted) return new Halt('failed', NOT_STARTED, 'not-started', true);
  const kind = classify(e);
  return AI_PAUSE.includes(kind) ? new Halt('failed', failure(e).error, kind) : null;
};

const keysOf = (link: ReportsLink) => link.roots.flatMap((r) => r.include.map((f) => folderKey(r.root, f)));

/** Reads the linked, ticked reports for skills, beside the skills worker: one call at a time, the `report_files` rows are its
 * checkpoint. A report's text reaches the AI only through the context folders' own reading. */
@Injectable()
export class ReportReader implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('report-reader');
  /** The live run's stop. */
  private ac?: AbortController;
  /** Resolves when the newest run has returned. */
  private done: Promise<void> = Promise.resolve();
  private own?: ReportScan;
  private runs = 0;
  files = new ReportFiles();
  timeoutMs = TIMEOUT_MS.reportSkills;

  constructor(
    @Inject(DB) private readonly handle: DbHandle,
    @Inject(PipelineService) private readonly pipeline: PipelineService,
    @Inject(AI_MODELS) private readonly models: Models,
    @Inject(CLOCK) private readonly now: () => number,
    @Inject(AI_TOOLS_OPTS) private readonly opts: AiToolsOpts,
  ) {}

  private get db() {
    return this.handle.db;
  }

  onModuleInit(): void {
    if (readScan(this.handle).state === 'running') this.launch(); // the process stopped while reading
  }

  /** The row stays `running`: the next boot goes on. */
  onModuleDestroy(): void {
    this.ac?.abort();
  }

  /** The linked context folders with the ticked folders only; null when nothing may be read. */
  link(): ReportsLink | null {
    const link = reportsLink(this.handle, this.opts.cfg, this.opts.home);
    if (!link) return null;
    const out = new Set(readScan(this.handle).leftOut);
    return { ...link, roots: link.roots.map(({ root, include }) => ({ root, include: include.filter((f) => !out.has(folderKey(root, f))) })) };
  }

  running(): boolean {
    return !!this.ac && !this.ac.signal.aborted;
  }

  /** The ticked files: the live run's own scan, else one made now. Null when nothing is linked. */
  async scan(): Promise<ReportScan | null> {
    if (this.running() && this.own) return this.own;
    const link = this.link();
    return link && this.files.scan(link);
  }

  /** Read, Go on and Try again. */
  async start(): Promise<void> {
    const busy = () => {
      if (this.running()) throw new ConflictException('Your context folders are already being read');
    };
    busy();
    const link = this.link();
    if (!link) throw new ConflictException('No context folder is linked');
    const { files } = await this.files.scan(link);
    busy(); // a second press while this one looked
    const plan = planReports(files, this.db.select().from(reportFiles).all(), ['failed']);
    if (!plan.fresh.length && !plan.retried.length) throw new ConflictException('There are no new files to read');
    putScan(this.handle, { state: 'running', error: null });
    this.launch();
  }

  stop(): void {
    if (!this.running()) throw new ConflictException('There is no reading to stop');
    putScan(this.handle, { state: 'stopped', error: null });
    this.ac!.abort();
  }

  /** A new run begins only when the one before has returned, so there is never a second call. */
  private launch(): void {
    const ac = (this.ac = new AbortController());
    this.own = undefined;
    this.done = this.done.then(() => this.run(ac.signal)).finally(() => {
      if (this.ac === ac) this.ac = undefined;
    });
  }

  /** `signal` alone says that this run was stopped: once it is, nothing is written. */
  private async run(signal: AbortSignal): Promise<void> {
    const run = ++this.runs;
    const started = this.now();
    /** Groups whose report failed alone. */
    const held: Group[] = [];
    let sent = 0;
    let end: Halt | { state: 'done'; error: null; why?: undefined };
    try {
      const link = this.link();
      if (!link) throw new Halt('stopped', null);
      /** Every linked folder, the left out ones too. */
      const linked = new Set(keysOf(reportsLink(this.handle, this.opts.cfg, this.opts.home)!));
      /** The link as it is now, as long as it serves what this run began with. */
      const same = () => {
        const now = this.link();
        if (!now || JSON.stringify(now.roots) !== JSON.stringify(link.roots)) throw new Halt('stopped', null);
        return now;
      };
      const scan = await this.files.scan(link);
      signal.throwIfAborted();
      this.own = scan;
      const plan = planReports(scan.files, this.db.select().from(reportFiles).all(), ['failed', 'hidden']);
      this.db.transaction(() => {
        for (const { file, how, skillsJson } of plan.free) this.put(file, how, skillsJson);
        const present = new Set(scan.files.map((f) => f.path));
        const hashes = new Set(scan.files.map((f) => f.hash));
        for (const { path, folder, hash } of this.db.select().from(reportFiles).all()) {
          // Gone from a folder read whole; or its folder is no longer linked and its text is here again, as after a rename.
          const gone = scan.folders.includes(folder) || (!linked.has(folder) && hashes.has(hash));
          if (gone && !present.has(path)) this.db.delete(reportFiles).where(eq(reportFiles.path, path)).run();
        }
      });
      this.log.log({ event: 'report-run-started', run, files: scan.files.length, free: plan.free.length, batches: plan.batches.length });

      let inRow = 0;
      const call = async (groups: Group[]) => {
        if (!(await this.readBatch(groups, link.roots, same, signal))) return;
        sent++;
        inRow = 0;
      };
      /** A single report's failure; an error of the whole run goes up. */
      const failed = (e: unknown) => {
        signal.throwIfAborted();
        if (e instanceof ReportsNotStarted) this.log.warn({ event: 'report-folders-not-opened', run, kind: e.kind });
        const halt = halting(e);
        if (halt) throw halt;
        this.log.warn({ event: 'report-call-failed', run, kind: classify(e) });
      };
      for (const batch of plan.batches) {
        try {
          await call(batch);
        } catch (e) {
          failed(e);
          for (const group of batch) {
            try {
              await call([group]);
            } catch (alone) {
              failed(alone);
              held.push(group);
              if (++inRow === 3) throw new Halt('failed', SOME_FAILED, 'three-in-a-row', true);
            }
          }
        }
      }
      end = held.length && !sent ? new Halt('failed', SOME_FAILED, 'nothing-worked', true) : { state: 'done', error: null };
    } catch (e) {
      const halt = halting(e);
      if (!halt && !signal.aborted) this.log.error({ event: 'report-run-broke', run, kind: e instanceof Error ? e.name : typeof e });
      end = halt ?? new Halt('failed', BROKEN, 'broken');
    }
    const ended = () => ({ event: 'report-run-ended', run, calls: sent, failed: held.length, ms: this.now() - started });
    if (signal.aborted) {
      this.log.log({ ...ended(), state: 'stopped' });
      return;
    }
    try {
      this.db.transaction(() => {
        if (end.state === 'done' || (end as Halt).keep) for (const file of held.flat()) this.put(file, 'failed', '[]');
        putScan(this.handle, { state: end.state, error: end.error, ...(end.state === 'done' && { readAt: new Date(this.now()) }) });
      });
      this.log.log({ ...ended(), state: end.state, why: end.why });
    } catch (e) {
      this.log.error({ event: 'report-run-not-saved', run, kind: e instanceof Error ? e.name : typeof e });
    }
  }

  private put(file: ReportFile, how: Row['how'], skillsJson: string): void {
    const { path, folder, day, title, hash } = file;
    const row = { folder, day, title, hash, how, skillsJson, readAt: new Date(this.now()) };
    this.db.insert(reportFiles).values({ path, ...row }).onConflictDoUpdate({ target: reportFiles.path, set: row }).run();
  }

  private notPaused(): void {
    const { aiPaused } = this.pipeline.state();
    if (aiPaused) throw new Halt('failed', errorMessage(aiPaused.kind, { message: aiPaused.message }), aiPaused.kind);
  }

  /** A write in the middle of a batch: its error is the run's, not a report's. */
  private store(write: () => void): void {
    try {
      write();
    } catch (e) {
      this.log.error({ event: 'report-store-failed', kind: e instanceof Error ? e.name : typeof e });
      throw new Halt('failed', BROKEN, 'broken');
    }
  }

  /** The paths of a group that still hold the scanned text. */
  private async unchanged(link: ReportsLink, group: Group): Promise<Group> {
    const out: Group = [];
    for (const file of group) if (await stillScanned(link, file)) out.push(file);
    return out;
  }

  /** One batch: its texts as the context folders show them, one AI call, its rows. A path they do not show gets a `hidden` row and
   * leaves its group, and the next path with that text is read in its place. False, with no call made, when nothing is left. */
  private async readBatch(groups: Group[], folders: ReportsLink['roots'], same: () => ReportsLink, signal: AbortSignal): Promise<boolean> {
    const reports: { group: Group; text: string }[] = [];
    let pending = groups;
    while (pending.length) {
      const link = same();
      const heads: { group: Group; file: ReportFile }[] = [];
      for (const group of pending) {
        const [file] = await this.unchanged(link, group);
        if (file) heads.push({ group, file });
      }
      if (!heads.length) break;
      this.notPaused();
      const texts = await readTexts(folders, heads.map((h) => h.file.path), signal);
      pending = [];
      for (const { group, file } of heads) {
        // Asked again: changed while it was read, the text may be another one's. It is left for the next run.
        // Its group goes round again, without it: an unchanged twin is read in its place.
        if (!(await stillScanned(link, file))) {
          pending.push(group);
          continue;
        }
        const text = texts.get(file.path);
        if (typeof text === 'string') reports.push({ group, text });
        else {
          signal.throwIfAborted();
          this.store(() => this.put(file, 'hidden', '[]'));
          group.splice(group.indexOf(file), 1);
          pending.push(group);
        }
      }
    }
    if (!reports.length) return false;
    same(); // the tool or a folder may have been taken away while they were read
    const sentAs = reports.map((r, i) => ({ id: `r${i + 1}`, text: r.text }));
    const reply = await this.ask(sentAs, signal);
    if (reply.skills.length && !reply.skills.some((s) => sentAs.some((r) => r.id === s.report))) throw new Error('The reply names no sent report');
    const link = same();
    const rows: { file: ReportFile; skillsJson: string }[] = [];
    for (const [i, { group }] of reports.entries()) {
      const found = reply.skills.filter((s) => s.report === sentAs[i].id && s.use === 'worked');
      const kinds = new Map(found.flatMap((s) => cleanNames([s.name]).map((name) => [skillKey(name), s.kind] as const)));
      const skillsJson = JSON.stringify(cleanNames(found.map((s) => s.name)).map((name) => ({ name, kind: kinds.get(skillKey(name)) })));
      for (const file of await this.unchanged(link, group)) rows.push({ file, skillsJson });
    }
    signal.throwIfAborted();
    this.store(() => this.db.transaction(() => {
      for (const { file, skillsJson } of rows) this.put(file, 'ai', skillsJson);
    }));
    return true;
  }

  /** The names the AI is to copy: My skills, then those it found before, newest first. Never a report's own line. */
  private names(): string[] {
    const { list, edits, window } = readSettings(this.handle);
    const mine = effectiveSkills(list ?? [], edits ?? {}, { window, year: new Date(this.now()).getFullYear() }).map((s) => s.name);
    const found = this.db.select().from(reportFiles).where(eq(reportFiles.how, 'ai')).orderBy(desc(reportFiles.readAt)).all()
      .flatMap((r) => (JSON.parse(r.skillsJson) as { name: string }[]).map((s) => s.name));
    const byKey = new Map<string, string>();
    for (const name of [...mine, ...found]) if (!byKey.has(skillKey(name))) byKey.set(skillKey(name), name);
    return [...byKey.values()].slice(0, 300);
  }

  private async ask(reports: { id: string; text: string }[], signal: AbortSignal): Promise<ReportSkillsCall> {
    for (;;) {
      signal.throwIfAborted();
      this.notPaused();
      const epoch = this.pipeline.authEpoch;
      const started = this.now();
      try {
        const res = await bounded(this.models, 'reportSkills', prompts.reportSkills(this.names(), reports), ReportSkillsCall, signal, this.timeoutMs);
        this.log.log({ event: 'report-call-done', reports: reports.length, ms: this.now() - started, costUsd: res.costUsd });
        return res.output;
      } catch (e) {
        // A login a sign-in has since replaced: the call is made again, as the pipeline does.
        if (!(classify(e) === 'ai_auth' && epoch < this.pipeline.authEpoch)) throw e;
      }
    }
  }
}
