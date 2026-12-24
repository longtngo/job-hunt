import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { toast } from '@/lib/messages';
import { MessageBar } from '@/features/shell/MessageBar';
import { useQueryClient } from '@tanstack/react-query';
import { TriangleAlert } from 'lucide-react';
import { EMPTY_TRACE, type ChatEvent, type ChatInput, type ChatMessage } from '@jh/shared';
import { ApiError, notFound } from '@/api/client';
import { sendChat, useChat, useClearChat, useStopChat } from '@/api/chat';
import { useApplyEnabled, useApplyRun, useJob, useProfile } from '@/api/hooks';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { Callout } from '../applying/ApplyPanel';
import { ContextsLine } from './ContextsLine';
import { MessageMeta } from './MessageMeta';
import { WorkLog, Working } from './WorkLog';
import { applyEvent, noteOf, type LiveTrace } from './liveTrace';

const suggestions = (company: string) => [`Why do you want to work at ${company}?`, 'What should I know before the interview?', 'Is the pay worth it for this role?', 'Summarise the research in 5 bullets'];
const rowKey = (m?: ChatMessage) => (m ? `${m.id}:${m.at}` : '');
/** A reply that is streaming now: `from` is the newest row's key when it was sent, `q` the question not yet saved (null on a retry). */
type Live = LiveTrace & { from: string; q: string | null; startedAt: number };

const Paragraphs = ({ text }: { text: string }) => text.split(/\n\s*\n/).map((p, i) => <p key={i} className="mb-1.5 whitespace-pre-wrap last:mb-0">{p}</p>);
/** An event from the wire: an object with a known type and the fields applyEvent reads. Anything else is skipped. */
const known = (e: unknown): e is ChatEvent => {
  const { type, text, call, down } = (e ?? {}) as Record<string, unknown>;
  const obj = (v: unknown) => typeof v === 'object' && v !== null;
  return type === 'text' ? typeof text === 'string' : type === 'call' ? obj(call) && typeof (call as { id?: unknown }).id === 'string' : type === 'down' && obj(down);
};
const Cursor = () => <span aria-hidden className="inline-block h-3.5 w-[7px] animate-pulse bg-foreground align-[-2px]" />;
export const Bubble = ({ text, className }: { text: string; className?: string }) => (
  <div className={cn('max-w-[80%] rounded-2xl bg-muted px-3 py-2 [overflow-wrap:anywhere]', className)}><Paragraphs text={text} /></div>
);
const Mine = ({ m }: { m: ChatMessage }) => (
  <div className="group/msg grid justify-items-end gap-1">
    <Bubble text={m.text} />
    <MessageMeta at={m.at} text={m.text} side="user" />
  </div>
);
/** An answer has no bubble; a failure note, when there is one, opens it. */
const Answer = ({ note, children }: { note: string | null; children: React.ReactNode }) => (
  <div data-answer className="[overflow-wrap:anywhere]">
    {note && <p className="mb-1.5 flex items-start gap-1.5 text-xs text-mid"><TriangleAlert className="mt-0.5 size-3.5 shrink-0" /><span>{note}</span></p>}
    {children}
  </div>
);

/** A question with no answer: the reason as given (a raw provider message may lack a full stop), then what is kept, on its own line. */
const Failed = ({ title, reason, retry }: { title: string; reason?: string | null; retry: (() => void) | null }) => (
  <Callout tone="lo">
    <div className="[overflow-wrap:anywhere]"><b>{title}</b> {reason}</div>
    <div className="mt-1 flex items-center gap-2">Your question is kept.{retry && <Button size="sm" variant="outline" onClick={retry}>Try again</Button>}</div>
  </Callout>
);

function Reply({ m, retry }: { m: ChatMessage; retry: (() => void) | null }) {
  const trace = m.trace ?? EMPTY_TRACE; // an older API sends rows with no trace
  if (m.outcome === 'error') return <div className="grid grid-cols-[minmax(0,1fr)] gap-1.5"><WorkLog calls={trace.calls} /><Failed title="Couldn't get an answer." reason={m.error} retry={retry} /></div>;
  return (
    <div className="group/msg grid grid-cols-[minmax(0,1fr)] gap-1.5">
      <WorkLog calls={trace.calls} />
      <Answer note={noteOf(trace)}><Paragraphs text={m.text} /></Answer>
      {m.outcome === 'stopped' && <div className="text-xs text-muted-foreground">Stopped.</div>}
      {m.text.trim() && <MessageMeta at={m.at} text={m.text} side="assistant" />}
    </div>
  );
}

/** The saved rows. Memoised: a streamed chunk re-renders SideChat, not this. */
const History = memo(function History({ messages, retry }: { messages: ChatMessage[]; retry: (() => void) | null }) {
  return messages.map((m, i) => (m.role === 'user' ? <Mine key={m.id} m={m} /> : <Reply key={m.id} m={m} retry={i === messages.length - 1 ? retry : null} />));
});

/** What the panel shows for a chat whose job is not there (a link to a deleted job): the title, the job's number, what happened, Close. */
function Gone({ jobId, onClose }: { jobId: number; onClose: () => void }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-1.5 border-b px-3 py-2">
        <b className="text-sm font-semibold">Side chat</b>
        <Button size="sm" variant="ghost" className="ml-auto" onClick={onClose}>Close</Button>
      </div>
      <div className="grid justify-items-start gap-3 px-5 py-5 text-sm text-muted-foreground">
        <div>
          <h2 className="text-lg leading-tight font-semibold text-foreground">This job isn't here any more</h2>
          <div className="font-mono text-xs">Job #{jobId}</div>
        </div>
        <p role="status">The chat in this link belonged to a job that was deleted.</p>
        <Button onClick={onClose}>Close</Button>
      </div>
    </div>
  );
}

/** `onClose` closes this chat's tab in the side panel (the notice for a job that is not there has a Close). */
export function SideChat({ jobId, hidden, bar, onAddSource, onManageSources, onClose }: { jobId: number; hidden: boolean; /** The message is shown above the box. */ bar?: boolean; onAddSource: () => void; onManageSources: () => void; onClose: () => void }) {
  const qc = useQueryClient();
  const [streaming, setStreaming] = useState(false);
  const [live, setLive] = useState<Live | null>(null);
  const [text, setText] = useState('');
  const [clearing, setClearing] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const msgs = useRef<HTMLDivElement>(null);
  const chat = useChat(jobId, { hidden, streaming });
  // A hidden tab reads neither the job nor its apply run (both poll); they load from the cache when it is shown.
  const applyOn = useApplyEnabled(); // off: no run is read, so no essay chips
  const jobQ = useJob(hidden ? null : jobId);
  const job = jobQ.data;
  const resumeFile = useProfile().data?.resumeFile ?? null;
  // Questions live on a run with a page open: a queued run has none yet and a confirm run none left (its 1 s poll would buy nothing).
  const asking = applyOn && job?.applying && job.applying.state !== 'queued' && job.applying.state !== 'confirm' ? job.applying.runId : null;
  const essays = useApplyRun(hidden ? null : asking).data?.questions.filter((q) => q.kind === 'essay') ?? [];
  const stop = useStopChat(jobId);
  // A hidden tab neither polls nor refetches on focus: shown again, it reads the chat at once (a reply may have started or ended meanwhile).
  const wasHidden = useRef(hidden);
  const { refetch } = chat;
  useEffect(() => {
    if (wasHidden.current && !hidden) void refetch();
    wasHidden.current = hidden;
  }, [hidden, refetch]);
  const clear = useClearChat(jobId);
  const messages = chat.data?.messages;
  const busy = chat.data?.busy ?? false;
  const last = messages?.at(-1);
  const reportsOn = chat.data?.sources?.some((s) => s.key === 'reports' && !s.why) ?? false;

  // I15: the live reply is derived, never cleared by an effect. It shows while a reply is coming and its saved row has not arrived: the saved
  // reply is the newest row, it is the assistant's, and it is not the row that was newest at send. (The refetch lands a commit before `streaming` ends.)
  const saved = !!live && last?.role === 'assistant' && rowKey(last) !== live.from;
  const showLive = live !== null && (streaming || busy) && !saved;
  // A retry's error row is already deleted on the server: hide it while the retry streams (before the refetch).
  // A boolean dep, not `live`: `live` changes on every chunk and would re-render the memoised History each time.
  const hideError = showLive && live.q === null && last?.outcome === 'error' && rowKey(last) === live.from;
  const shown = useMemo(() => (hideError ? messages!.slice(0, -1) : messages), [messages, hideError]);
  const pendingQ = showLive && live.q !== null && rowKey(last) === live.from;

  // Follows new text only while the reader is at the bottom: one who scrolled up to reread is left there.
  const stick = useRef(true);
  const onScroll = () => { const el = msgs.current; if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; };
  // `hidden` too: a display:none scroller ignores scrollTop, so a reply that landed while hidden is scrolled to on show.
  useLayoutEffect(() => { const el = msgs.current; if (el && stick.current) el.scrollTop = el.scrollHeight; }, [messages, live?.text, hidden]);

  const send = useCallback(async (body: ChatInput) => {
    const q = 'text' in body ? body.text : null;
    setLive({ from: rowKey(qc.getQueryData<{ messages: ChatMessage[] }>(['chat', jobId])?.messages.at(-1)), q, text: '', calls: [], down: [], startedAt: Date.now() });
    setStreaming(true);
    stick.current = true;
    try {
      await sendChat(qc, jobId, body, (e) => known(e) && setLive((l) => l && applyEvent(l, e)));
    } catch (e) {
      // A refusal (400/404/409) saved nothing: drop the live bubble even when another window's reply keeps the chat busy.
      // A 5xx (a proxy timing out before the first token) may come while the server still answers: the busy rule decides.
      if (e instanceof ApiError && e.status < 500) setLive(null);
      if (q !== null) setText((t) => t || q);
      toast.error(e instanceof ApiError ? e.message : "Couldn't send that.");
    } finally {
      setStreaming(false);
      // A dropped read leaves the server still answering: keep the partial text until the poll sees it done.
      if (!qc.getQueryData<{ busy: boolean }>(['chat', jobId])?.busy) setLive(null);
    }
  }, [qc, jobId]);
  const retry = useCallback(() => void send({ retry: true }), [send]);

  const canSend = !streaming && !busy && !!messages; // not before the rows load: `from` must be the real newest row
  // A question with no reply and nothing coming: the API restarted mid-reply. The server retries a trailing question.
  const unanswered = canSend && last?.role === 'user';
  const submit = (t: string) => {
    if (!canSend || !t.trim()) return;
    setText('');
    void send({ text: t });
  };

  const error = chat.error;
  if (notFound(error) || notFound(jobQ.error)) return <><Gone jobId={jobId} onClose={onClose} />{bar && <MessageBar />}</>;

  // progress.phase is set on a research run only.
  const researching = job?.progress?.phase === 'researching' || job?.progress?.phase === 'finding';

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-1.5 border-b px-3 py-2">
        <b className="text-sm font-semibold">Side chat</b>
        <Button size="icon-sm" variant="ghost" className="ml-auto" aria-label="Clear this chat" title="Clear this chat" onClick={() => setClearing(true)}>🗑</Button>
      </div>
      {job && <div className="truncate px-4 pt-3 pb-1 text-center text-xs text-muted-foreground">💬 Context from · {job.company} · {job.title}</div>}
      <ContextsLine job={job} resumeFile={resumeFile} sources={chat.data?.sources ?? []} onAdd={onAddSource} onManage={onManageSources} />
      {researching && <div className="mx-3.5 mt-1"><Callout tone="mid">Company research is still running. Answers use the post, the score and your resume until it finishes.</Callout></div>}
      <div ref={msgs} onScroll={onScroll} className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] content-start gap-3 overflow-auto px-3.5 pt-2 pb-3.5">
        {error ? (
          <Callout tone="lo">{error.message} <Button size="sm" variant="outline" onClick={() => void chat.refetch()}>Retry</Button></Callout>
        ) : !messages ? (
          <><Skeleton className="h-11 w-3/5 justify-self-end" /><Skeleton className="h-[90px] w-[85%]" /><Skeleton className="h-11 w-1/2 justify-self-end" /></>
        ) : !messages.length && !showLive ? (
          <div className="m-auto grid max-w-[360px] justify-items-center gap-2.5 p-5 text-center">
            <b>Ask anything about this job</b>
            <div className="text-xs text-muted-foreground">{reportsOn ? 'The AI reads the post, the company research, the score, your resume and your reports, and can search the web. Paste a question from the application to get a draft.' : 'The AI reads the post, the company research, the score and your resume, and can search the web. Paste a question from the application to get a draft.'}</div>
            <div className="flex flex-wrap justify-center gap-1.5">
              {job && suggestions(job.company ?? 'this company').map((s) => <Button key={s} size="sm" variant="outline" disabled={!canSend} onClick={() => submit(s)}>{s}</Button>)}
            </div>
          </div>
        ) : (
          <>
            <History messages={shown!} retry={canSend ? retry : null} />
            {unanswered && <Failed title="No answer came back." retry={retry} />}
            {pendingQ && <Bubble text={live.q!} className="justify-self-end" />}
            {showLive && (
              <div className="grid grid-cols-[minmax(0,1fr)] gap-1.5">
                <WorkLog calls={live.calls} live={!live.text || live.calls.some((c) => c.status === 'running')} />
                {live.text && <Answer note={noteOf(live)}><Paragraphs text={live.text} />{streaming && <Cursor />}</Answer>}
                <Working startedAt={live.startedAt} />
              </div>
            )}
          </>
        )}
      </div>
      {bar && <MessageBar />}
      <div className="grid gap-1.5 px-3 py-2.5">
        {essays.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {essays.map((q) => (
              <Button key={q.fieldId} size="sm" variant="outline" className="h-auto border-dashed py-0.5 text-left whitespace-normal" onClick={() => { setText(`Draft an answer to: ${q.label}`); input.current?.focus(); }}>Ask about: {q.label}</Button>
            ))}
          </div>
        )}
        <div className="grid gap-1.5 rounded-xl border bg-card p-2">
          <Textarea
            ref={input} aria-label="Message" value={text} onChange={(e) => setText(e.target.value)} placeholder="Ask about this job, or paste a question from the application"
            className="min-h-11 resize-none border-0 p-0 focus-visible:ring-0"
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(text); } }}
          />
          <div className="flex items-center gap-1.5">
            <span className="text-xs text-muted-foreground">Enter to send · Shift+Enter new line</span>
            {(streaming || busy) && <Button size="icon-sm" variant="outline" className="ml-auto" aria-label="Stop" onClick={() => stop.mutate()}>■</Button>}
            <Button size="icon-sm" className={streaming || busy ? 'rounded-full' : 'ml-auto rounded-full'} aria-label="Send" disabled={!canSend || !text.trim()} onClick={() => submit(text)}>↑</Button>
          </div>
        </div>
      </div>
      <Dialog open={clearing} onOpenChange={(o) => { if (!o && !clear.isPending) setClearing(false); }}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>Clear this chat?</DialogTitle>
            <DialogDescription>Every message in this job's side chat is deleted.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" disabled={clear.isPending} onClick={() => setClearing(false)}>Cancel</Button>
            <Button variant="destructive" disabled={clear.isPending} onClick={() => clear.mutateAsync().then(() => setClearing(false), () => undefined)}>Clear</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
