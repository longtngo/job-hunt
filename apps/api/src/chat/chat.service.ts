import { ConflictException, Inject, Injectable, Logger } from '@nestjs/common';
import { CHAT_HISTORY_MAX, CHAT_TEXT_MAX, ChatInput, errorMessage, prompts, type ChatData, type ChatJob, type ChatRole, type JobDetail } from '@jh/shared';
import { streamText } from 'ai';
import { asc, eq } from 'drizzle-orm';
import type { ServerResponse } from 'node:http';
import { classify } from '../ai/classify';
import type { Models } from '../ai/models';
import { AiTimeout, TIMEOUT_MS } from '../ai/tasks';
import type { DbHandle } from '../db/db';
import { chatMessages } from '../db/schema';
import { DB } from '../db/tokens';
import { JobsService } from '../jobs/jobs.service';
import { parse } from '../parse';
import { AI_MODELS } from '../pipeline/pipeline.module';
import { ProfileService } from '../profile/profile.service';

/** The time the AI gets to answer; a spec provides a short one. */
export const CHAT_TIMEOUT_MS = Symbol('CHAT_TIMEOUT_MS');
export const CHAT_TIMEOUT_DEFAULT = TIMEOUT_MS.chat;
const TIMED_OUT = "The AI didn't answer within 3 minutes.";
/** A run can end with no text (its turns spent on tools): saved as an error so the user gets Try again, not an empty bubble. */
const NO_ANSWER = 'The AI came back empty.';

export type ChatRow = typeof chatMessages.$inferSelect;
/** A cut at `n` UTF-16 units that never leaves half a surrogate pair. */
const cut = (s: string, n: number) => s.slice(0, n).replace(/[\uD800-\uDBFF]$/, '');

/** The model's history: the answered turns (a user row followed by a non-empty done or stopped reply) before `q`, newest first until
 * the budget is spent (a pair that does not fit ends it: an older, smaller one is never skipped to), oldest first, then `q`. Each text is cut to the input cap before it counts. */
export function historyOf(rows: ChatRow[], q: ChatRow): { role: ChatRole; content: string }[] {
  const before = rows.filter((r) => r.id < q.id);
  const question = cut(q.text, CHAT_TEXT_MAX);
  let used = question.length;
  const pairs: { role: ChatRole; content: string }[][] = [];
  for (let i = before.length - 2; i >= 0; i--) {
    const [u, a] = [before[i], before[i + 1]];
    if (u.role !== 'user' || a.role !== 'assistant' || a.outcome === 'error' || !a.text.trim()) continue;
    const pair = [{ role: 'user' as const, content: cut(u.text, CHAT_TEXT_MAX) }, { role: 'assistant' as const, content: cut(a.text, CHAT_TEXT_MAX) }];
    used += pair[0].content.length + pair[1].content.length;
    if (used > CHAT_HISTORY_MAX) break;
    pairs.unshift(pair);
    i--;
  }
  return [...pairs.flat(), { role: 'user', content: question }];
}

/** What the prompt is given about a job: pruned, no ids or run state. */
export function chatJobOf(d: JobDetail): ChatJob {
  const s = d.scoreDetail;
  return {
    company: d.company ?? '', title: d.title ?? '', location: d.location, workMode: d.workMode, salary: d.salary, technologies: d.techs, description: d.parse?.description ?? null,
    facts: (d.companyResearch?.research?.facts ?? []).map((f) => ({ key: f.key, value: f.value, asOf: f.asOf ?? null, sources: f.sources })),
    score: s && { score: s.score, rationale: s.rationale, strengths: s.strengths, gaps: s.gaps },
    notes: d.notes, status: d.status,
  };
}

@Injectable()
export class ChatService {
  private readonly log = new Logger('chat');
  private readonly live = new Map<number, AbortController>();
  constructor(
    @Inject(DB) private readonly handle: DbHandle,
    private readonly jobs: JobsService,
    private readonly profiles: ProfileService,
    @Inject(AI_MODELS) private readonly models: Models,
    @Inject(CHAT_TIMEOUT_MS) private readonly timeoutMs: number,
  ) {}

  private get db() {
    return this.handle.db;
  }
  private rows(jobId: number) {
    return this.db.select().from(chatMessages).where(eq(chatMessages.jobId, jobId)).orderBy(asc(chatMessages.id)).all();
  }

  get(jobId: number): ChatData {
    this.jobs.job(jobId); // 404
    const messages = this.rows(jobId).map((r) => ({ id: r.id, role: r.role, text: r.text, outcome: r.outcome, error: r.error, at: r.createdAt.toISOString() }));
    return { messages, busy: this.live.has(jobId) };
  }

  stop(jobId: number): void {
    this.live.get(jobId)?.abort();
  }

  clear(jobId: number): void {
    this.jobs.job(jobId); // 404
    if (this.live.has(jobId)) throw new ConflictException('A reply is still coming.');
    this.db.delete(chatMessages).where(eq(chatMessages.jobId, jobId)).run();
  }

  async send(jobId: number, body: unknown, res: ServerResponse): Promise<void> {
    const detail = this.jobs.detail(jobId);
    const input = parse(ChatInput, body);
    if (this.live.has(jobId)) throw new ConflictException('A reply is still coming.');
    // Synchronous from the live check to live.set (better-sqlite3 transactions do not yield): nothing can interleave.
    const history = this.db.transaction((tx) => {
      const rows = this.rows(jobId);
      let q: ChatRow;
      if ('retry' in input) {
        const [last, prev] = [rows.at(-1), rows.at(-2)];
        if (last?.role === 'user') q = last;
        else if (last?.outcome === 'error' && prev?.role === 'user') {
          tx.delete(chatMessages).where(eq(chatMessages.id, last.id)).run();
          q = prev;
        } else throw new ConflictException('Nothing to try again.');
      } else {
        q = tx.insert(chatMessages).values({ jobId, role: 'user', text: input.text, createdAt: new Date() }).returning().get();
      }
      return historyOf(rows, q);
    });
    const ac = new AbortController();
    this.live.set(jobId, ac);
    let promptChars = 0;
    const historyRows = history.length - 1;
    const t0 = Date.now();
    let text = '', outcome: 'done' | 'stopped' | 'error' = 'error', err: unknown = null;
    let first: number | null = null, last = t0, maxGap = 0, toolCalls = 0, finishReason = '', costUsd: number | null = null;
    const timeout = AbortSignal.timeout(this.timeoutMs);
    try {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-accel-buffering': 'no' });
      const system = prompts.chat(chatJobOf(detail), this.profiles.chatProfile());
      promptChars = system.length + history.reduce((n, m) => n + m.content.length, 0);
      this.log.log(`chat-start ${JSON.stringify({ jobId, promptChars, historyRows })}`);
      const r = streamText({ model: this.models.chat(), system, messages: history, maxRetries: 0, onError: () => undefined, abortSignal: AbortSignal.any([ac.signal, timeout]) });
      for await (const part of r.fullStream) {
        if (part.type === 'text-delta') {
          const now = Date.now();
          first ??= now - t0;
          maxGap = Math.max(maxGap, now - last);
          last = now;
          text += part.text;
          res.write(part.text);
        } else if (part.type === 'tool-call') toolCalls++;
        else if (part.type === 'finish') finishReason = part.finishReason;
        else if (part.type === 'error') err = part.error;
      }
      outcome = ac.signal.aborted ? 'stopped' : err || timeout.aborted || !text.trim() ? 'error' : 'done';
      if (outcome === 'done') {
        const meta = await Promise.resolve(r.providerMetadata).catch(() => undefined); // a cost that cannot be read is no cost, never a failed reply
        const c = (meta?.['claude-code'] as { costUsd?: unknown } | undefined)?.costUsd;
        costUsd = typeof c === 'number' && Number.isFinite(c) ? c : null;
      }
    } catch (e) {
      outcome = ac.signal.aborted ? 'stopped' : 'error';
      err = e;
    } finally {
      if (outcome === 'error' && timeout.aborted) err = new AiTimeout(this.timeoutMs);
      const kind = outcome === 'error' ? classify(err) : null;
      const message = err instanceof Error ? err.message : String(err ?? '');
      try {
        this.db.insert(chatMessages).values({
          jobId, role: 'assistant', text, outcome, costUsd, createdAt: new Date(),
          error: kind && (err instanceof AiTimeout ? TIMED_OUT : err == null ? NO_ANSWER : errorMessage(kind, { message })),
        }).run();
      } catch (e) {
        this.log.error(`chat-row-failed ${JSON.stringify({ jobId, message: String(e instanceof Error ? e.message : e).slice(0, 300) })}`);
      } finally {
        this.log.log(`chat-done ${JSON.stringify({ jobId, outcome, promptChars, historyRows, firstChunkMs: first, maxGapMs: maxGap, totalMs: Date.now() - t0, toolCalls, finishReason, chars: text.length, costUsd, errorKind: kind, message: kind ? message.slice(0, 300) : '' })}`);
        this.live.delete(jobId);
        res.end();
      }
    }
  }
}
