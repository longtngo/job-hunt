// The AI reading of a form (backlog 5, design §3): an outline in, the form's questions out. The AI gets the outline alone: not the job,
// the resume, the profile or the site. The app holds the limits. Logs carry counts, never a word of the page.
import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, NotFoundException, type OnModuleDestroy } from '@nestjs/common';
import { FormReadOutput, prompts, type FormReading, type ReadRefused } from '@jh/shared';
import { eq } from 'drizzle-orm';
import type { Models } from '../ai/models';
import { runTask } from '../ai/tasks';
import type { DbHandle } from '../db/db';
import { profile } from '../db/schema';
import { DB } from '../db/tokens';
import { CLOCK } from '../jobs/jobs.service';
import { AI_MODELS } from '../pipeline/pipeline.module';
import { storedApply } from '../profile/profile.service';
import { jobForPage } from './job-for-page';
import { forAi } from './outline';
import { SavedAnswers } from './saved-answers';

/** `tab`: names the browser's tab; `page`: the page in it. `one`: the person pointed at the question. */
export type ReadBody = { pageUrl: string; frameUrl?: string; tab: string; page: string; one?: true; outline: string; wrote: string[] };
type Reading = { id: string; at: number; ac: AbortController; out: { state: 'reading' | 'failed' } | { state: 'done' } & FormReadOutput };

const PER_PAGE = 2;
const PER_FORM = 6;
const MAX_LIVE = 5;
const KEEP_MS = 30 * 60_000;
/** How long the readings of one application count. */
const COUNT_MS = 12 * 60 * 60_000;
const NEVER = /(^|\.)linkedin\.com$/;

@Injectable()
export class FormReads implements OnModuleDestroy {
  private readonly log = new Logger('fill');
  private readonly live = new Map<string, Reading>();
  // ponytail: counted in memory, so a restart of the app starts the counts again. Upgrade path: a table.
  private readonly counts = new Map<string, { n: number; at: number }>();

  constructor(
    @Inject(DB) private readonly handle: DbHandle,
    @Inject(AI_MODELS) private readonly models: Models,
    @Inject(CLOCK) private readonly now: () => number,
    private readonly answers: SavedAnswers,
  ) {}

  onModuleDestroy() {
    for (const r of this.live.values()) r.ac.abort();
    this.live.clear();
  }

  start(b: ReadBody): FormReading {
    this.sweep();
    const hosts = [b.pageUrl, b.frameUrl].flatMap((u) => (u ? [URL.parse(u)?.hostname ?? ''] : []));
    if (hosts.some((h) => NEVER.test(h))) return this.refuse('site', b);
    // One application: the tab's form of one job; with no job known, of one site.
    const at = jobForPage(this.handle, b);
    const form = `${b.tab}\n${at ? ('job' in at ? at.job : at.maybe) : hosts.at(-1)}`;
    const page = `${b.tab}\n\n${b.page}`;
    // The page got its job since: what was read of it before counts on.
    const before = `${b.tab}\n${hosts.at(-1)}`;
    const had = (k: string) => this.counts.get(k)?.n ?? 0;
    if (form !== before && this.counts.has(before)) {
      this.counts.set(form, { n: had(form) + had(before), at: this.now() });
      this.counts.delete(before);
    }
    if (had(form) >= PER_FORM) return this.refuse('form', b);
    if (!b.one && had(page) >= PER_PAGE) return this.refuse('page', b);
    if ([...this.live.values()].filter((r) => r.out.state === 'reading').length >= MAX_LIVE) return this.refuse('busy', b);

    const details = storedApply(this.handle.db.select().from(profile).where(eq(profile.id, 1)).get()!.applyJson);
    // Too long to be read whole: never cut and guessed at, and no reading is counted.
    const text = forAi(b.outline, { details, saved: this.answers.list().map((s) => s.answer), wrote: b.wrote });
    if (text === null) return this.refuse('long', b);
    const r: Reading = { id: randomUUID(), at: this.now(), ac: new AbortController(), out: { state: 'reading' } };
    this.live.set(r.id, r);
    for (const k of b.one ? [form] : [form, page]) this.counts.set(k, { n: had(k) + 1, at: this.now() });
    void this.read(r, text, hosts.at(-1)!, had(form), b.one === true);
    return this.get(r.id);
  }

  private async read(r: Reading, text: string, site: string, nth: number, one: boolean): Promise<void> {
    const t0 = Date.now();
    const said = { event: 'fill-read', id: r.id, site, nth, ...(one && { one }), chars: text.length };
    try {
      const { output } = await runTask(this.models, 'formRead', prompts.formRead(text), FormReadOutput, r.ac.signal);
      r.out = { state: 'done', ...output };
      this.log.log({ ...said, ok: true, questions: output.questions.length, aimed: output.aimedAtAi.length, ms: Date.now() - t0 });
    } catch (e) {
      r.out = { state: 'failed' };
      this.log.log({ ...said, ok: false, error: e instanceof Error ? e.name : 'unknown', ms: Date.now() - t0 });
    }
  }

  private refuse(why: ReadRefused, b: ReadBody): FormReading {
    this.log.log({ event: 'fill-read', refused: why, site: URL.parse(b.frameUrl ?? b.pageUrl)?.hostname ?? null });
    return { refused: why };
  }

  get(id: string): FormReading {
    const r = this.live.get(id);
    if (!r) throw new NotFoundException('That form is no longer being read.');
    return { id, ...r.out } as FormReading;
  }

  stop(id: string): void {
    this.live.get(id)?.ac.abort();
    this.live.delete(id);
  }

  private sweep() {
    for (const r of this.live.values()) if (this.now() - r.at >= KEEP_MS) this.stop(r.id);
    for (const [k, c] of this.counts) if (this.now() - c.at >= COUNT_MS) this.counts.delete(k);
  }
}
