import { cleanNames, effectiveSkills, guessKind, indexSkills, skillKey, skillScore, StoredMatch, type FoundSkill, type ReportAnswer, type ReportFolderPatch, type ReportSkillsStatus, type SkillKind } from '@jh/shared';
import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import { asc, desc, eq, isNull } from 'drizzle-orm';
import { AI_TOOLS_OPTS, reportsLink, type AiToolsOpts } from '../ai-tools/ai-tools.service';
import { folderKey } from '../context-folders/context-folders';
import type { DbHandle } from '../db/db';
import { foldsOf } from '../jobs/duplicates';
import { jobs, reportFiles, reportScan, runs, skillMatches } from '../db/schema';
import { DB } from '../db/tokens';
import { cardCompany, CLOCK } from '../jobs/jobs.service';
import { storedObject } from '../stored-json';
import { countReports } from './report-files';
import { planReports, putScan, readScan, ReportReader } from './report-reader';
import { SkillsView } from './skills-view';
import { readSettings } from './state';

/** What one batch takes: 32 s the AI, 10 s the reading. */
const BATCH_SECONDS = 42;

type Answers = Map<string, { name: string; answer: 'yes' | 'no' }>;

/** The keys a skill of My skills goes by: its own name's, and without its bracket. */
const keysOf = (name: string) => cleanNames([name]).map(skillKey);

/** What the report-skills routes read and write; the reading itself is ReportReader's. */
@Injectable()
export class ReportsView {
  constructor(
    @Inject(DB) private readonly handle: DbHandle,
    @Inject(ReportReader) private readonly reader: ReportReader,
    @Inject(SkillsView) private readonly skills: SkillsView,
    @Inject(CLOCK) private readonly now: () => number,
    @Inject(AI_TOOLS_OPTS) private readonly opts: AiToolsOpts,
  ) {}

  private get db() {
    return this.handle.db;
  }

  /** The linked tool with every folder, the left out ones too. */
  private link() {
    return reportsLink(this.handle, this.opts.cfg, this.opts.home);
  }

  async status(): Promise<ReportSkillsStatus | null> {
    const link = this.link();
    if (!link) return null;
    const out = new Set(readScan(this.handle).leftOut);
    const leftOut = link.roots.map(({ root, include }) => ({ root, include: include.filter((f) => out.has(folderKey(root, f))) }));
    const [scan, unticked] = await Promise.all([this.reader.scan(), countReports(leftOut)]);
    const files = scan?.files ?? [];
    // After the scan, in one go with the rows: a run may have ended meanwhile.
    const stored = readScan(this.handle);
    // `running` with no run: its last write failed, so nothing goes on until a press.
    const broke = stored.state === 'running' && !this.reader.running();
    const state = broke ? 'failed' : stored.state;
    const error = broke ? 'Your context folders could not be read.' : stored.error;
    const rows = this.db.select().from(reportFiles).all();
    // As start(): a press from any state tries the failed ones again.
    const plan = planReports(files, rows, ['failed']);
    const done = new Map(rows.filter((r) => r.how === 'line' || r.how === 'ai').map((r) => [r.path, r.hash]));
    const folders = link.roots.flatMap(({ root, include }) => include.map((name) => {
      const key = folderKey(root, name);
      const on = !out.has(key);
      return { key, name, files: on ? files.filter((f) => f.folder === key).length : (unticked.get(key) ?? 0), on };
    }));
    return {
      state, error, readAt: stored.readAt?.toISOString() ?? null, folders,
      total: files.length,
      read: files.filter((f) => done.get(f.path) === f.hash).length,
      fresh: plan.fresh.length,
      needAi: plan.batches.flat().length,
      minutes: Math.ceil((plan.batches.length * BATCH_SECONDS) / 60),
      failed: plan.retried.length,
    };
  }

  private answers(): Answers {
    const json = this.db.select({ json: reportScan.answersJson }).from(reportScan).where(eq(reportScan.id, 1)).get()?.json;
    return new Map(Object.entries(JSON.parse(json ?? '{}') as Record<string, { name: string; answer: 'yes' | 'no' }>));
  }

  private mySkills() {
    const s = readSettings(this.handle);
    return effectiveSkills(s.list ?? [], s.edits ?? {}, { window: s.window, year: new Date(this.now()).getFullYear() });
  }

  /** The skills the stored reports show; `listed`: the page shows it. */
  private all() {
    if (!this.link()) return [];
    const found = new Map<string, { name: string; kind?: SkillKind; reports: FoundSkill['reports']['newest'] }>();
    for (const r of this.db.select().from(reportFiles).orderBy(desc(reportFiles.day), asc(reportFiles.path)).all()) {
      for (const s of JSON.parse(r.skillsJson) as { name: string; kind?: SkillKind }[]) {
        const key = skillKey(s.name);
        const skill = found.get(key) ?? { name: s.name, reports: [] };
        skill.kind ??= s.kind; // a report's own line names none
        skill.reports.push({ title: r.title, folder: r.folder.slice(r.folder.indexOf('/') + 1), day: r.day });
        found.set(key, skill);
      }
    }
    const answers = this.answers();
    const skills = this.mySkills();
    const mine = new Set(skills.flatMap((s) => keysOf(s.name)));
    const off = new Set(skills.filter((s) => s.edit?.counts === 'never').flatMap((s) => keysOf(s.name)));
    const edited = new Set(Object.keys(readSettings(this.handle).edits ?? {}));
    return [...found].map(([key, { name, kind, reports }]) => {
      const stored = answers.get(key)?.answer ?? null;
      // A `yes` holds while its edit does and is not Off: once removed in My skills, a resume that names the skill does not bring it back.
      const answer = stored === 'yes' && !(mine.has(key) && edited.has(key) && !off.has(key)) ? null : stored;
      // In My skills and not added from here: not one to offer. One answered here and Off there is.
      const listed = !mine.has(key) || answer === 'yes' || (!!stored && off.has(key));
      return { key, name, kind: kind ?? guessKind(name), answer, listed, reports: { n: reports.length, newest: reports.slice(0, 3) } };
    });
  }

  /** As the job screen's x: a skill on the read list is turned off, one that was only added is removed. */
  private takeOut(key: string, name: string) {
    const { list, edits } = readSettings(this.handle);
    const { name: _name, listKind: _listKind, ...edit } = edits?.[key] ?? {};
    const read = list?.some((s) => skillKey(s.name) === key);
    this.skills.put({ edits: [[name, read ? { ...edit, counts: 'never' } : null]] });
  }

  found(): FoundSkill[] {
    const listed = this.all().filter((s) => s.listed);
    const missed = this.missed(new Set(listed.filter((s) => s.answer === 'yes').map((s) => s.key)));
    const companies = new Map<number, string | null>();
    const company = ({ id, byHand }: { id: number; byHand: boolean }) => {
      if (!companies.has(id)) companies.set(id, cardCompany(this.db.select().from(runs).where(eq(runs.jobId, id)).orderBy(asc(runs.id)).all(), byHand));
      return companies.get(id)!;
    };
    return listed.map(({ key, listed: _listed, ...s }) => {
      const of = missed.get(key) ?? [];
      const names = new Set<string>();
      for (const job of of) {
        if (names.size === 6) break; // the page shows five: a sixth says there are others
        const name = company(job);
        if (name) names.add(name);
      }
      return { ...s, jobs: { n: of.length, names: [...names] } };
    }).sort((a, b) => b.jobs.n - a.jobs.n || b.reports.n - a.reports.n || a.name.localeCompare(b.name));
  }

  /** By skill, the jobs not archived whose match has an unmet item naming it, newest first. `without`: the skills added from here
   * are left out of My skills, so an added one keeps its count. */
  private missed(without: Set<string>) {
    const missed = new Map<string, { id: number; byHand: boolean }[]>();
    if (!readSettings(this.handle).list) return missed; // no match is calculated without a list
    const index = indexSkills(this.mySkills().filter((s) => !without.has(skillKey(s.name))));
    const rows = this.db.select({ id: jobs.id, byHand: jobs.byHand, reply: skillMatches.replyJson }).from(skillMatches)
      .innerJoin(jobs, eq(jobs.id, skillMatches.jobId)).where(isNull(jobs.archivedAt)).orderBy(desc(jobs.id)).all();
    const folds = foldsOf(this.handle);
    for (const { id, byHand, reply } of rows) {
      if (folds.has(id)) continue; // a folded copy is not a job
      const match = StoredMatch.safeParse(storedObject(reply)).data;
      if (!match) continue;
      const unmet = skillScore(match, index).items.filter((i) => i.result !== 'match');
      for (const key of new Set(unmet.flatMap((i) => i.options.map((o) => skillKey(o.skill))))) {
        missed.set(key, [...(missed.get(key) ?? []), { id, byHand }]);
      }
    }
    return missed;
  }

  async folders({ key, on }: ReportFolderPatch): Promise<ReportSkillsStatus | null> {
    if (this.reader.running()) throw new ConflictException('Stop reading your context folders first');
    const known = this.link()?.roots.some((r) => r.include.some((f) => folderKey(r.root, f) === key));
    if (!known) throw new BadRequestException(`${JSON.stringify(key)} is not a linked folder`);
    const out = new Set(readScan(this.handle).leftOut);
    if (on) out.delete(key);
    else out.add(key);
    putScan(this.handle, { leftOutJson: JSON.stringify([...out]) });
    return this.status();
  }

  /** `yes` adds the skill to My skills; `no` or null after it removes it. One transaction with the answer. */
  answer({ name, answer, edit }: ReportAnswer): FoundSkill[] {
    // All of them: one just turned off is not listed, and its Undo must still find it.
    const skill = this.all().find((s) => s.key === skillKey(name));
    if (!skill) throw new BadRequestException(`${JSON.stringify(name)} is not a found skill`);
    this.db.transaction(() => {
      const answers = this.answers();
      // Already added: a second `yes` would write over what was changed on it since.
      if (answer === 'yes' && (skill.answer !== 'yes' || edit)) {
        this.skills.put({ edits: [[skill.name, { kind: skill.kind, ...(edit ?? { counts: 'always' }) }]] });
      } else if (answer !== 'yes' && skill.answer === 'yes') {
        this.takeOut(skill.key, skill.name);
      }
      if (answer) answers.set(skill.key, { name: skill.name, answer });
      else answers.delete(skill.key);
      putScan(this.handle, { answersJson: JSON.stringify(Object.fromEntries(answers)) });
    });
    return this.found();
  }
}
