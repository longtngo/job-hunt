import { ConflictException, Inject, Injectable, Logger } from '@nestjs/common';
import { CHAT_HISTORY_MAX, CHAT_TEXT_MAX, ChatInput, companyKey, EARLIER_ANSWER_MAX, EARLIER_RUNS_MAX, errorMessage, prompts, type ChatData, type EarlierApplication, type FieldSource, type ChatEvent, type ChatSource, type ChatJob, type ChatRole, type JobDetail, type ToolCall } from '@jh/shared';
import { streamText } from 'ai';
import { and, asc, desc, eq, or, sql } from 'drizzle-orm';
import type { ServerResponse } from 'node:http';
import { classify as classifyError } from '../ai/classify';
import type { Models, Server } from '../ai/models';
import { searchGuard } from '../ai/search-guard';
import { AiTimeout, TIMEOUT_MS } from '../ai/tasks';
import type { DbHandle } from '../db/db';
import { applyRuns, chatMessages, sentForms } from '../db/schema';
import { formOf } from '../jobs/sent-forms';
import { DB } from '../db/tokens';
import { JobsService, originalLabel } from '../jobs/jobs.service';
import { parse } from '../parse';
import { safeExtract, storedRun } from '../stored-json';
import { AI_MODELS } from '../pipeline/pipeline.module';
import { ProfileService } from '../profile/profile.service';
import { callOf, classify, parseTrace, resultOf } from './chat-trace';

/** The time the AI gets to answer; a spec provides a short one. */
export const CHAT_TIMEOUT_MS = Symbol('CHAT_TIMEOUT_MS');
/** The chat's MCP servers, read from the table each call: the ones in use, and every ticked one with why it is not. */
export const CHAT_SERVERS = Symbol('CHAT_SERVERS');
type ChatServers = { enabled(): Server[]; ticked(): ChatSource[] };
export const CHAT_TIMEOUT_DEFAULT = TIMEOUT_MS.chat;
const TIMED_OUT = "The AI didn't answer within 3 minutes.";
/** A run can end with no text (its turns spent on tools): saved as an error so the user gets Try again, not an empty bubble. */
const NO_ANSWER = 'The AI came back empty.';

/** The only answers the chat is shown from an earlier application. An allowlist: every other source (self-ID, contact details) stays out. */
const ESSAY_SOURCES: ReadonlySet<string> = new Set<FieldSource>(['essay', 'essay-edited', 'drafted']);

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
    // Pay was looked up for the title at research time; after a re-read with no research since, it may be for another post.
    outsidePay: d.companyResearch?.sinceRead ? (d.companyResearch.pay?.figures.map(({ title, source, figure, asOf }) => ({ title, source, figure, asOf })) ?? null) : null,
  };
}

/** Only the exact `application/x-ndjson` token asks for events; a wildcard or no header gets plain text (never `req.accepts()`, which says yes to both). */
const wantsNdjson = (accept: string | undefined): boolean => (accept ?? '').split(',').some((t) => t.split(';')[0].trim().toLowerCase() === 'application/x-ndjson');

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
    @Inject(CHAT_SERVERS) private readonly servers: ChatServers,
  ) {}

  private get db() {
    return this.handle.db;
  }
  private rows(jobId: number) {
    return this.db.select().from(chatMessages).where(eq(chatMessages.jobId, jobId)).orderBy(asc(chatMessages.id)).all();
  }

  /** The newest submitted applications to this job or company that carry an essay answer. Never throws: a chat without them still works. */
  private earlier(jobId: number): EarlierApplication[] {
    try {
      const key = companyKey(originalLabel(this.db, jobId)?.company ?? '');
      const same = key ? or(eq(applyRuns.jobId, jobId), sql`${safeExtract(applyRuns.fieldsJson, '$.companyKey')} = ${key}`) : eq(applyRuns.jobId, jobId);
      // ponytail: reads every matching run (one company's applications) and every submitted form; page them if that ever grows large.
      const found = this.db.select().from(applyRuns).where(and(eq(applyRuns.state, 'submitted'), same)).orderBy(desc(applyRuns.id)).all()
        .map((r) => ({ jobId: r.jobId, at: r.endedAt ?? r.createdAt, essays: (storedRun(r.fieldsJson)?.fields ?? []).filter((f) => ESSAY_SOURCES.has(f.source)) as { label: string; value: string }[] }));
      for (const r of this.db.select().from(sentForms).where(eq(sentForms.state, 'sent')).all()) {
        if (r.jobId !== jobId && (!key || companyKey(originalLabel(this.db, r.jobId)?.company ?? '') !== key)) continue;
        // The long answers only, whoever wrote them: no contact detail is one.
        found.push({ jobId: r.jobId, at: r.at, essays: formOf(r).answers.filter((a) => a.long && a.from !== 'details') });
      }
      return found.sort((a, b) => b.at.getTime() - a.at.getTime()).flatMap(({ jobId: id, at, essays }) => {
        const answers = essays.filter((f) => f.value.trim()).map((f) => ({ question: f.label, answer: cut(f.value, EARLIER_ANSWER_MAX) }));
        return answers.length ? [{ title: originalLabel(this.db, id)?.title ?? '', at: at.toISOString(), answers }] : [];
      }).slice(0, EARLIER_RUNS_MAX);
    } catch {
      this.log.warn(`chat-earlier-unreadable ${JSON.stringify({ jobId })}`); // code only
      return [];
    }
  }

  get(jobId: number): ChatData {
    this.jobs.job(jobId); // 404
    const messages = this.rows(jobId).map((r) => ({ id: r.id, role: r.role, text: r.text, outcome: r.outcome, error: r.error, at: r.createdAt.toISOString(), trace: parseTrace(r.traceJson, () => this.log.warn(`chat-trace-unreadable ${JSON.stringify({ jobId, id: r.id })}`)) }));
    let sources: ChatData['sources'] = [];
    try {
      sources = this.servers.ticked();
    } catch {
      this.log.warn(`chat-sources-unreadable ${JSON.stringify({ jobId })}`); // code only; a bad servers row never fails the read
    }
    const earlier = this.earlier(jobId).map(({ title, at }) => ({ title, at }));
    return { messages, busy: this.live.has(jobId), sources, earlier };
  }

  stop(jobId: number): void {
    this.live.get(jobId)?.abort();
  }

  clear(jobId: number): void {
    this.jobs.job(jobId); // 404
    if (this.live.has(jobId)) throw new ConflictException('A reply is still coming.');
    this.db.delete(chatMessages).where(eq(chatMessages.jobId, jobId)).run();
  }

  async send(jobId: number, body: unknown, res: ServerResponse, accept?: string): Promise<void> {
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
    const ndjson = wantsNdjson(accept);
    /** One place that writes what the client sees: a line per event for NDJSON, the text events alone otherwise. */
    const emit = (e: ChatEvent) => {
      if (ndjson) res.write(`${JSON.stringify(e)}\n`);
      else if (e.type === 'text') res.write(e.text);
    };
    let pendingSep = false;
    let servers: Server[] = [];
    const calls = new Map<string, ToolCall>();
    const started = new Map<string, number>();
    const down: { key: string; name: string }[] = [];
    let mcp: { key: string; status: string }[] = [], statusMs: number | null = null;
    let meta: Record<string, unknown> | undefined;
    /** A call's end: the elapsed time is set, the call is logged (codes only) and emitted; the row upserts by id on the client. */
    const end = (c: ToolCall, end: Partial<ToolCall>) => {
      Object.assign(c, end, { ms: Date.now() - (started.get(c.id) ?? t0) });
      this.log.log(`chat-call ${JSON.stringify({ jobId, source: c.source, tool: c.tool, status: c.status, ms: c.ms, reason: c.reason?.code ?? null })}`);
      emit({ type: 'call', call: c });
    };
    try {
      res.writeHead(200, { 'content-type': ndjson ? 'application/x-ndjson; charset=utf-8' : 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-accel-buffering': 'no' });
      servers = this.servers.enabled(); // inside the try: a throw ends the send as an error row, never leaves the chat live
      const profile = this.profiles.chatProfile();
      const earlier = this.earlier(jobId);
      const system = prompts.chat(chatJobOf(detail), profile, { tools: servers.length > 0, reports: servers.some((s) => s.key === 'reports'), calls: profile.toolCalls }, earlier);
      promptChars = system.length + history.reduce((n, m) => n + m.content.length, 0);
      this.log.log(`chat-start ${JSON.stringify({ jobId, promptChars, historyRows })}`);
      const contact = this.profiles.contact();
      const model = this.models.chat({
        servers,
        guard: searchGuard({
          ...contact,
          texts: [profile.resumeText, profile.linkedinText, profile.preferences.note, ...profile.preferences.dealbreakers, detail.notes, ...earlier.flatMap((e) => e.answers.map((a) => a.answer))].map((t) => t ?? ''),
          // The role and the employer are searched together, in either order.
          publicTexts: [detail.title, detail.company, detail.parse?.description, `${detail.title ?? ''} ${detail.company ?? ''}`, `${detail.company ?? ''} ${detail.title ?? ''}`].map((t) => t ?? ''),
        }),
        onMcpStatus: (list) => {
          statusMs ??= Date.now() - t0;
          mcp = servers.filter((s) => s.argv).map((s) => ({ key: s.key, status: list.find((x) => x.name === s.key)?.status ?? 'missing' }));
          for (const m of mcp) if (m.status !== 'connected' && !down.some((d) => d.key === m.key)) {
            const d = { key: m.key, name: servers.find((s) => s.key === m.key)!.name };
            down.push(d);
            emit({ type: 'down', down: d });
          }
        },
      });
      const r = streamText({ model, system, messages: history, maxRetries: 0, onError: () => undefined, abortSignal: AbortSignal.any([ac.signal, timeout]) });
      for await (const part of r.fullStream) {
        if (part.type === 'text-start') {
          if (text !== '') pendingSep = true;
        } else if (part.type === 'text-delta') {
          if (part.text.trim() === '' && (pendingSep || text === '')) continue;
          const now = Date.now();
          first ??= now - t0;
          maxGap = Math.max(maxGap, now - last);
          last = now;
          if (pendingSep) {
            text += '\n\n';
            emit({ type: 'text', text: '\n\n' });
            pendingSep = false;
          }
          text += part.text;
          emit({ type: 'text', text: part.text });
        } else if (part.type === 'tool-call') {
          toolCalls++;
          const c = callOf(part.toolCallId, part.toolName, part.input, servers);
          calls.set(c.id, c);
          started.set(c.id, Date.now());
          emit({ type: 'call', call: c });
        } else if (part.type === 'tool-result') {
          const c = calls.get(part.toolCallId);
          if (c) end(c, resultOf(part.toolName, part.output, servers));
        } else if (part.type === 'tool-error') {
          const c = calls.get(part.toolCallId);
          if (c) end(c, classify(part.toolName, part.error instanceof Error ? part.error.message : String(part.error), { keys: servers.map((s) => s.key), down: down.map((d) => d.key), earlier: [...calls.values()] }));
        }
        else if (part.type === 'finish') finishReason = part.finishReason;
        else if (part.type === 'error') err = part.error;
      }
      outcome = ac.signal.aborted ? 'stopped' : err || timeout.aborted || !text.trim() ? 'error' : 'done';
      meta = await Promise.resolve(r.providerMetadata).catch(() => undefined); // a cost that cannot be read is no cost, never a failed reply
      if (outcome === 'done') {
        const c = (meta?.['claude-code'] as { costUsd?: unknown } | undefined)?.costUsd;
        costUsd = typeof c === 'number' && Number.isFinite(c) ? c : null;
      }
    } catch (e) {
      outcome = ac.signal.aborted ? 'stopped' : 'error';
      err = e;
    } finally {
      if (outcome === 'error' && timeout.aborted) err = new AiTimeout(this.timeoutMs);
      // A call with no terminal part (the run was cut short) ends with the cause of the cut.
      const code = ac.signal.aborted ? 'stopped' : timeout.aborted ? 'answer-timeout' : 'stream-error';
      const all = [...calls.values()];
      // A search cut short may be one the guard was about to deny: its query is not kept.
      for (const c of all) if (c.status === 'running') end(c, { status: 'failed', reason: { code }, ...(c.source === 'web' && { arg: '' }) });
      const kind = outcome === 'error' ? classifyError(err) : null;
      const message = err instanceof Error ? err.message : String(err ?? '');
      try {
        this.db.insert(chatMessages).values({
          jobId, role: 'assistant', text, outcome, costUsd, createdAt: new Date(),
          traceJson: JSON.stringify({ v: 1, calls: all, down }),
          error: kind && (err instanceof AiTimeout ? TIMED_OUT : err == null ? NO_ANSWER : errorMessage(kind, { message })),
        }).run();
      } catch (e) {
        this.log.error(`chat-row-failed ${JSON.stringify({ jobId, message: String(e instanceof Error ? e.message : e).slice(0, 300) })}`);
      } finally {
        this.log.log(`chat-done ${JSON.stringify({ jobId, outcome, promptChars, historyRows, firstChunkMs: first, maxGapMs: maxGap, totalMs: Date.now() - t0, toolCalls, lookups: all.length, failed: all.filter((c) => c.status === 'failed').length, denied: all.filter((c) => c.status === 'denied').length, sessionId: (meta?.['claude-code'] as { sessionId?: unknown } | undefined)?.sessionId ?? null, mcp, statusMs, finishReason, chars: text.length, costUsd, errorKind: kind, message: kind ? message.slice(0, 300) : '' })}`);
        this.live.delete(jobId);
        res.end();
      }
    }
  }
}
