import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type MutableRefObject, type ReactNode } from 'react';
import { justOpened, refused, tooSoon } from '@/lib/too-soon';
import { ArrowUpIcon, ChevronDownIcon, ChevronLeftIcon, ChevronsRightIcon, EyeIcon, MoreHorizontal, PencilIcon, SquareIcon, TriangleAlert } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { CHAT_TEXT_MAX, EMPTY_TRACE, type ChatInput, type ChatMessage } from '@jh/shared';
import { notFound } from '@/api/client';
import { useChat, useClearChat, useStopChat } from '@/api/chat';
import { useJob, useJobs, useProfile } from '@/api/hooks';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { MessageBar } from '@/features/shell/MessageBar';
import { tip } from '@/features/shell/KeyTip';
import { useDrafts } from '@/lib/drafts';
import { focusLost } from '@/lib/return-focus';
import { useCompact } from '@/lib/use-compact';
import { cn } from '@/lib/utils';
import { plain } from '@/features/shared/markdown-parse';
import { Markdown } from '@/features/shared/Markdown';
import { openPostOf, useRemoved } from '../detail/other-posts';
import { ContextsLine } from './ContextsLine';
import { MessageMeta } from './MessageMeta';
import { WorkLog, Working } from './WorkLog';
import { noteOf } from './liveTrace';
import { askChat, chatMark, draftStore, recentChats, rowKey, seenChat, stopWhenHeard, takeBack, useChats, type Chats } from './live';
import { groupsOf, startersOf, type Starter } from './starters';

const Callout = ({ tone, children }: { tone: 'muted' | 'mid' | 'lo' | 'hi'; children: React.ReactNode }) => (
  <div className={cn('rounded-[7px] px-3 py-2 text-sm', { muted: 'bg-muted text-muted-foreground', mid: 'bg-mid-soft text-mid', lo: 'bg-lo-soft text-lo', hi: 'bg-hi-soft text-hi' }[tone])}>{children}</div>
);

/** Where the last block ends in no words (a table, a card): styles.css hides this one and draws the cursor after the words otherwise. */
const Cursor = () => <span aria-hidden data-caret className="inline-block h-3.5 w-[7px] animate-pulse bg-foreground align-[-2px] motion-reduce:animate-none" />;
/** On the muted fill (your own bubble, the box's preview) what is muted itself would not show. */
const ON_MUTED = '[&_code]:bg-card [&_pre]:bg-card [&_th]:bg-card';
export const Bubble = ({ text, className }: { text: string; className?: string }) => (
  <div className={cn('max-w-[85%] rounded-xl border bg-muted px-3 py-2 [overflow-wrap:anywhere]', ON_MUTED, className)}><Markdown text={text} /></div>
);
const Mine = memo(({ m }: { m: ChatMessage }) => (
  <div className="group/msg grid justify-items-end gap-1">
    <Bubble text={m.text} />
    <MessageMeta at={m.at} text={m.text} side="user" />
  </div>
));
/** The box's preview: parsed again only when the words change, not while an answer arrives beside it. */
const Previewed = memo(Markdown);
/** An answer has no bubble; a failure note, when there is one, opens it. */
const Answer = ({ note, live, children }: { note: string | null; live?: boolean; children: ReactNode }) => (
  <div data-answer data-live={live || undefined} className="[overflow-wrap:anywhere]">
    {note && <p className="mb-1.5 flex items-start gap-1.5 text-xs text-mid"><TriangleAlert className="mt-0.5 size-3.5 shrink-0" /><span>{note}</span></p>}
    {children}
  </div>
);

/** A question with no answer: the reason as given (a raw provider message may lack a full stop), then what is kept, on its own line. */
const Failed = ({ title, reason, retry }: { title: string; reason?: string | null; retry: (() => void) | null }) => (
  <Callout tone="mid">
    <div className="[overflow-wrap:anywhere]"><b>{title}</b> {reason}</div>
    <div className="mt-1 flex flex-wrap items-center gap-2">Your question is kept.{retry && <Button size="sm" variant="outline" className="pointer-coarse:h-11" onClick={retry}>Try again</Button>}</div>
  </Callout>
);

/** One answer, saved or arriving (`live`): the same elements either way, so the row that lands takes the arriving one's place without
 * disturbing what the reader selected. */
const Reply = memo(function Reply({ m, retry, live }: { m: ChatMessage; retry: (() => void) | null; live?: { startedAt: number; reading: boolean } }) {
  const trace = m.trace ?? EMPTY_TRACE; // an older API sends rows with no trace
  if (m.outcome === 'error') return <div className="grid grid-cols-[minmax(0,1fr)] gap-1.5"><WorkLog calls={trace.calls} /><Failed title="Couldn't get an answer." reason={m.error} retry={retry} /></div>;
  const running = trace.calls.some((c) => c.status === 'running');
  return (
    <div className="group/msg grid grid-cols-[minmax(0,1fr)] gap-1.5">
      <WorkLog calls={trace.calls} live={live && (!m.text || running)} />
      {(!live || m.text) && <Answer note={noteOf(trace)} live={live?.reading}><Markdown text={m.text} drafts live={!!live} />{live?.reading && <Cursor />}</Answer>}
      {m.outcome === 'stopped' && <div className="text-xs text-muted-foreground">Stopped.</div>}
      {live ? <Working startedAt={live.startedAt} label={running ? 'Looking things up' : m.text ? 'Writing the answer' : 'Thinking'} />
        : m.text.trim() && <MessageMeta at={m.at} text={m.text} side="assistant" />}
    </div>
  );
});

/** What stands for a chat whose job is not there (a link to a deleted job): the title, the job's number, what happened, Close. */
function Gone({ jobId, onClose }: { jobId: number; onClose: () => void }) {
  // The box went with the job, and with it focus: to what stands there now.
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (focusLost(null)) title.current?.focus(); }, []);
  return (
    <div className="m-auto grid max-w-sm justify-items-center gap-3 px-5 py-5 text-center text-sm text-muted-foreground">
      <h2 ref={title} tabIndex={-1} className="text-lg leading-tight font-semibold text-foreground outline-none">This job isn't here any more</h2>
      <div className="font-mono text-xs">Job #{jobId}</div>
      <p role="status">The chat in this link belonged to a job that was deleted.</p>
      <Button data-leave-chat className="pointer-coarse:h-11" onClick={onClose}>Close</Button>
    </div>
  );
}

const MARK = { ready: ['Answer ready', 'answer ready'], failed: ['Answer failed', 'answer failed'], wait: ['Writing an answer', 'writing an answer'] } as const;

const nameOf = (j: { company: string | null } | undefined, id: number) => j?.company ?? `job ${id}`;

/** The chats opened last, then the rest that have one: the menu's way to them, the newest first. */
function Recent({ jobId, onOpen }: { jobId: number; onOpen: (jobId: number) => void }) {
  const jobs = useJobs().data?.jobs ?? [];
  const chats = useChats((all) => all);
  const has = (id: number) => id !== jobId && jobs.some((j) => j.id === id && (j.hasChat || chats[id]?.live));
  const ids = [...new Set([...recentChats(), ...jobs.map((j) => j.id)])].filter(has).slice(0, 5);
  if (!ids.length) return null;
  return (
    <>
      <DropdownMenuLabel>Recent chats</DropdownMenuLabel>
      {ids.map((id) => {
        const j = jobs.find((x) => x.id === id)!;
        const mark = chatMark(chats[id]);
        return (
          <DropdownMenuItem key={id} className="grid justify-items-start gap-0 pointer-coarse:min-h-11" onSelect={() => onOpen(id)}>
            <span className="max-w-full truncate">{nameOf(j, id)}</span>
            <span className="max-w-full truncate text-xs text-muted-foreground">{mark ? MARK[mark][0] : j.title}</span>
          </DropdownMenuItem>
        );
      })}
      <DropdownMenuSeparator />
    </>
  );
}

/** Another job's answer, coming or waiting to be seen. */
const otherOf = (jobId: number) => (all: Chats) => {
  for (const [id, s] of Object.entries(all)) { const mark = chatMark(s); if (mark && Number(id) !== jobId) return `${id} ${mark}`; }
  return '';
};

interface SideChatProps {
  jobId: number;
  /** A page of its own, in the job's place: the way out is Back to the job, not a close button. */
  page?: boolean;
  /** The message is shown above the box. */
  bar?: boolean;
  /** Set when the person opened the chat: the box takes focus once. */
  focus?: MutableRefObject<boolean>;
  onClose: () => void;
  /** Opens another job's chat (a recent one, an answer that is ready). */
  onOpenChat?: (jobId: number) => void;
  onAddSource: () => void;
  onManageSources: () => void;
}

/** The chat about one job, beside it (or, on a phone, a page). Give it the job's id as its key. */
export function SideChat({ jobId, page, bar, focus, onClose, onOpenChat = () => undefined, onAddSource, onManageSources }: SideChatProps) {
  const qc = useQueryClient();
  const compact = useCompact();
  const drafts = useDrafts<string>();
  const key = `chat:${jobId}`;
  const [text, setOwn] = useState(() => {
    const kept = drafts.get(key) ?? draftStore.get(jobId) ?? '';
    if (kept) drafts.set(key, kept);
    return kept;
  });
  // The box shows its text as it will read. Writing again, or no words left, ends that.
  const [pv, setPv] = useState(false);
  const setText = useCallback((v: string) => { if (v) drafts.set(key, v); else drafts.delete(key); draftStore.set(jobId, v); setOwn(v); if (!v.trim()) setPv(false); }, [drafts, key, jobId]);
  // A question that was not sent went back in front of newer words.
  const [putBack, setPutBack] = useState(false);
  const over = text.trim().length - CHAT_TEXT_MAX;
  const [clearing, setClearing] = useState(false);
  const [sent, setSent] = useState(false); // Clear confirmed, the server not yet heard from
  const keep = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const msgs = useRef<HTMLDivElement>(null);
  const live = useChats((all) => all[jobId]?.live ?? null);
  const ready = useChats((all) => !!all[jobId]?.ready);
  const unsent = useChats((all) => all[jobId]?.draft ?? '');
  const other = useChats(otherOf(jobId));
  const reading = !!live?.reading;
  const chat = useChat(jobId, { streaming: reading });
  const jobQ = useJob(jobId);
  const job = jobQ.data;
  const removed = useRemoved(jobId);
  const post = job && openPostOf(job, removed);
  const jobs = useJobs().data?.jobs;
  const listed = jobs?.find((j) => j.id === jobId);
  const company = job?.company ?? listed?.company ?? null;
  const title = job?.title ?? listed?.title ?? '';
  const resumeFile = useProfile().data?.applyResume ?? null; // the file applications get
  // Questions live on a run with a page open: a queued run has none yet and a confirm run none left (its 1 s poll would buy nothing).
  const stop = useStopChat(jobId);
  const clear = useClearChat(jobId);
  useEffect(() => { if (clear.error) keep.current?.focus(); }, [clear.error]);
  const messages = chat.data?.messages;
  const busy = chat.data?.busy ?? false;
  const last = messages?.at(-1);
  const answering = busy || reading;

  // The chips of the job's status: what is going on now or comes next. A status this build does not know gets the To decide row.
  const starters = startersOf(job?.status);
  const groups = groupsOf(starters.more);
  // More ideas opens the rest in place and goes away itself; it is shut again in the next empty chat.
  const [more, setMore] = useState(false);
  const rest = useRef<HTMLDivElement>(null);
  useEffect(() => { if (messages?.length) setMore(false); }, [messages]);
  // The rest stand where the button was: the first of them takes the focus, not the button that went.
  useLayoutEffect(() => { if (more) rest.current?.querySelector<HTMLElement>('button')?.focus(); }, [more]);
  // A chip that had the focus can go when the job's status changes under the open chat: the box takes it, never nothing.
  // Only then: a job that has just loaded changes the chips too, and takes the focus from nobody.
  const onChip = useRef<HTMLElement | null>(null);
  const drawn = starters.first.map((c) => c.label).join(',') + '|' + starters.more.map((c) => c.label).join(',');
  const wasDrawn = useRef(drawn);
  useEffect(() => {
    if (wasDrawn.current === drawn) return;
    wasDrawn.current = drawn;
    if (onChip.current && !onChip.current.isConnected && focusLost(null)) input.current?.focus();
  }, [drawn]);

  // Stop and Send take each other's place, so a pointer press just after is the one meant for the other. Keys are meant.
  const sentAt = useRef(-Infinity);
  const endedAt = useRef(-Infinity);
  const wasAnswering = useRef(answering);
  const stopHadFocus = useRef(false);
  // Stop goes with the answer: read before it leaves the page, and the box takes its focus.
  const stopRef = useCallback((el: HTMLButtonElement | null) => (el ? () => { stopHadFocus.current = document.activeElement === el; } : undefined), []);
  useLayoutEffect(() => {
    if (wasAnswering.current && !answering) {
      endedAt.current = Date.now();
      if (stopHadFocus.current) input.current?.focus();
    }
    wasAnswering.current = answering;
  }, [answering]);
  const write = () => { setPv(false); input.current?.focus(); };

  // Opened by the person: the box is ready to type in. Following another job, or a link, takes no focus.
  useEffect(() => {
    if (!focus?.current) return;
    let timer: ReturnType<typeof setTimeout>, left = 20;
    // A menu that opened the chat holds the focus until it is gone.
    const take = () => {
      if (document.querySelector('[role="menu"], [role="dialog"][data-state="open"]') && --left) { timer = setTimeout(take, 50); return; }
      focus.current = false;
      input.current?.focus();
    };
    take();
    return () => clearTimeout(timer);
  }, [focus]);
  useEffect(() => { if (ready) seenChat(qc, jobId); }, [qc, jobId, ready]);
  // A question that could not be sent comes back to the box, in front of what was typed since.
  useEffect(() => {
    const q = unsent && takeBack(qc, jobId);
    if (!q) return;
    const typed = drafts.get(key);
    setText(typed ? `${q}\n${typed}` : q);
    setPutBack(!!typed);
  }, [unsent, drafts, key, setText, qc, jobId]);

  // I15: the live reply is derived, never cleared by an effect. It shows while a reply is coming and its saved row has not arrived: the saved
  // reply is the newest row, it is the assistant's, and it is not the row that was newest at send. (The refetch lands a commit before the read ends.)
  const saved = !!live && last?.role === 'assistant' && rowKey(last) !== live.from;
  const showLive = live !== null && (reading || busy) && !saved;
  // A retry's error row is already deleted on the server: hide it while the retry streams (before the refetch).
  const hideError = showLive && live.q === null && last?.outcome === 'error' && rowKey(last) === live.from;
  const shown = hideError ? messages!.slice(0, -1) : (messages ?? []);
  const pendingQ = showLive && live.q !== null && rowKey(last) === live.from;

  // The finished answer is read out once, whole; nothing is read while it arrives.
  const [said, setSaid] = useState('');
  const was = useRef(false);
  useEffect(() => {
    const coming = showLive || busy;
    if (was.current && !coming && last?.role === 'assistant' && !last.outcome?.match(/^(error|stopped)$/)) setSaid(plain(last.text, { drafts: true }));
    else if (coming) setSaid('');
    was.current = coming;
  }, [showLive, busy, last]);

  // Follows new text only while the reader is at the bottom: one who scrolled up to reread is left there.
  const stick = useRef(true);
  const onScroll = () => { const el = msgs.current; if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; };
  useLayoutEffect(() => { const el = msgs.current; if (el && stick.current) el.scrollTop = el.scrollHeight; }, [messages, live?.text]);

  const about = nameOf({ company }, jobId);
  const open = useRef(onOpenChat);
  open.current = onOpenChat;
  const send = useCallback((body: ChatInput) => {
    stick.current = true;
    void askChat(qc, jobId, body, about, (id) => open.current(id));
  }, [qc, jobId, about]);
  // The button that asked goes: the box has the focus it had.
  const retry = useCallback(() => { input.current?.focus(); send({ retry: true }); }, [send]);

  const canSend = !live && !busy && !!messages; // not before the rows load: `from` must be the real newest row
  // A question with no reply and nothing coming: the API restarted mid-reply. The server retries a trailing question.
  const unanswered = canSend && last?.role === 'user';
  const submit = (t: string) => {
    if (!canSend || !t.trim() || t.trim().length > CHAT_TEXT_MAX) return;
    setText('');
    setPutBack(false);
    send({ text: t });
  };
  // A chip: its short label on the screen, the whole question as its spoken name and its tooltip. A press sends the question.
  const chip = (c: Starter) => {
    const question = c.ask(company);
    return (
      <Button key={c.label} ref={justOpened} data-chip={c.label} variant="outline" className="h-auto min-h-9 max-w-full justify-start px-3 py-1.5 text-left font-normal whitespace-normal pointer-coarse:min-h-11" disabled={!canSend} aria-label={question} {...tip(question)} onClick={() => { input.current?.focus(); submit(question); }}>{c.label}</Button>
    );
  };

  const gone = notFound(chat.error) || notFound(jobQ.error);
  // The box grows and shrinks under the messages: a reader at the bottom stays there.
  useEffect(() => {
    const el = msgs.current;
    if (!el) return;
    const seen = new ResizeObserver(() => { if (stick.current) el.scrollTop = el.scrollHeight; });
    seen.observe(el);
    return () => seen.disconnect();
  }, [gone]);
  // progress.phase is set on a research run only.
  const researching = job?.progress?.phase === 'researching' || job?.progress?.phase === 'finding';
  const rows: { m: ChatMessage; live?: { startedAt: number; reading: boolean } }[] = shown.map((m) => ({ m }));
  if (pendingQ) rows.push({ m: { id: -1, role: 'user', text: live.q!, outcome: null, error: null, at: new Date(live.startedAt).toISOString(), trace: EMPTY_TRACE } });
  if (showLive) rows.push({ m: { id: 0, role: 'assistant', text: live.text, outcome: null, error: null, at: '', trace: { v: 1, calls: live.calls, down: live.down } }, live });

  const icon = cn(compact ? 'size-11' : 'size-9', '[@media(height<480px)]:size-[44px]');
  const boxIcon = cn(icon, 'pointer-coarse:size-11');
  const Heading = page ? 'h1' : 'h2';
  // The phone's job bar is under this page: its two answers are in the menu.
  const press = (k: 'p' | 'a') => document.querySelector<HTMLElement>(`[data-job-view="${jobId}"] [data-key="${k}"]`)?.click();
  return (
    <section
      aria-label="Chat" data-chat={jobId} className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-card text-sm"
      // A menu or a box that took Escape has said so.
      // A held Escape is one press: the one that ended the preview must not close the chat.
      onKeyDown={(e) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); if (e.repeat) return; if (pv) write(); else onClose(); } }}
    >
      {gone ? <>
        <Gone jobId={jobId} onClose={onClose} />
      </> : <>
        <div className="flex shrink-0 items-center gap-1 border-b py-1.5 pr-2 pl-4 [@media(height<480px)]:py-[2px]">
          {page && <Button variant="ghost" className={cn('-ml-3 shrink-0', compact ? 'h-11' : 'h-9', '[@media(height<480px)]:h-[44px]')} data-leave-chat aria-label="Back to the job" onClick={onClose}><ChevronLeftIcon />Job</Button>}
          <Heading data-chat-title tabIndex={-1} className="min-w-0 flex-1 text-base font-semibold">
            <span className="block truncate" title={about}>Ask about {about}</span>
            <span className="block truncate text-sm font-normal text-muted-foreground [@media(height<360px)]:hidden" title={title}>{title}</span>
          </Heading>
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="ghost" className={icon} aria-label="Chat options" title="Chat options"><MoreHorizontal /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="max-w-[min(18rem,calc(100vw-2rem))] min-w-52"
              // Printable keys do nothing here: a sentence with a space and Enter must not pick an entry by its first letters.
              onKeyDownCapture={(e) => { if (e.key.length === 1 && e.currentTarget.dataset.state !== 'closed') { e.preventDefault(); e.stopPropagation(); } }}
            >
              <Recent jobId={jobId} onOpen={onOpenChat} />
              <DropdownMenuItem className="pointer-coarse:min-h-11" onSelect={onManageSources}>What the chat may use</DropdownMenuItem>
              {rows.length > 0 && <DropdownMenuItem className="pointer-coarse:min-h-11" onSelect={() => setClearing(true)}>Clear this chat...</DropdownMenuItem>}
              {/* Last: the first entry, where an Enter falls, never decides on the job. */}
              {page && compact && job?.status === 'ingested' && !job.archived && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem className="min-h-11" onSelect={() => press('a')}>I applied</DropdownMenuItem>
                  <DropdownMenuItem className="min-h-11" onSelect={() => press('p')}>Pass</DropdownMenuItem>
                  {post && <DropdownMenuItem className="min-h-11" asChild><a href={post.href} title={post.label} aria-label={post.label} target="_blank" rel="noopener noreferrer">Open post</a></DropdownMenuItem>}
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
          {!page && <Button variant="ghost" data-leave-chat className={icon} aria-label="Hide chat" title="Hide chat" onClick={onClose}><ChevronsRightIcon /></Button>}
        </div>
        <ContextsLine job={job} resumeFile={resumeFile} sources={chat.data?.sources ?? []} earlier={chat.data?.earlier ?? []} onAdd={onAddSource} onManage={onManageSources} />
        {other && (() => {
          const [id, mark] = other.split(' ');
          return (
            <div className="shrink-0 border-b bg-accent px-4 py-1">
              <button type="button" className="text-left text-[13px] underline underline-offset-2 pointer-coarse:min-h-11" onClick={() => onOpenChat(Number(id))}>
                {nameOf(jobs?.find((j) => j.id === Number(id)), Number(id))}: {MARK[mark as keyof typeof MARK][1]}
              </button>
            </div>
          );
        })()}
        <div ref={msgs} onScroll={onScroll} role="region" aria-label="Messages" tabIndex={0} className={cn('relative grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] gap-4 overflow-auto p-4 [@media(height<480px)]:py-[4px] outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset', messages && !rows.length ? 'content-center-safe' : 'content-start')}>
          {chat.error ? (
            <Callout tone="lo">{chat.error.message} <Button size="sm" variant="outline" className="pointer-coarse:h-11" onClick={() => void chat.refetch()}>Retry</Button></Callout>
          ) : !messages ? (
            <><Skeleton className="h-11 w-3/5 justify-self-end" /><Skeleton className="h-[90px] w-[85%]" /><Skeleton className="h-11 w-1/2 justify-self-end" /></>
          ) : !messages.length && !showLive && !busy ? (
            <div className="grid gap-1">
              <b>Ask anything about this job</b>
              <div className="text-muted-foreground">The AI reads the post, the company research, the score{(chat.data?.sources ?? []).some((s) => s.key === 'reports' && !s.why) ? ', your resume and your context folders' : ' and your resume'}, and can search the web.</div>
              <div className="text-muted-foreground">Or paste a question from the application form to get a draft answer.</div>
              {job && (
                <div className="mt-3 grid gap-3" onFocus={(e) => { onChip.current = e.target; }}>
                  <div data-starters="" className="flex flex-wrap gap-2">
                    {starters.first.map(chip)}
                    {starters.more.length > 0 && !more && (
                      <Button ref={justOpened} variant="ghost" data-more="" className="h-auto min-h-9 px-2.5 pointer-coarse:min-h-11" onClick={() => setMore(true)}>
                        More ideas<ChevronDownIcon aria-hidden className="size-4" />
                      </Button>
                    )}
                  </div>
                  {more && groups.length > 0 && (
                    <div data-rest="" ref={rest} className="grid gap-3">
                      {groups.map((g) => (
                        <div key={g.group} className="grid gap-2">
                          <h3 className="text-xs font-semibold text-muted-foreground">{g.heading}</h3>
                          <div className="flex flex-wrap gap-2">{g.chips.map(chip)}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <>
              {/* By place, not id: the arriving answer and its saved row are the same element. */}
              {rows.map(({ m, live: l }, i) => (m.role === 'user' ? <Mine key={i} m={m} /> : <Reply key={i} m={m} live={l} retry={canSend && i === rows.length - 1 ? retry : null} />))}
              {unanswered && <Failed title="No answer came back." retry={retry} />}
              {/* Asked before a reload, or by another window: only that it is coming is known. */}
              {busy && !showLive && !saved && last?.role === 'user' && <Working startedAt={Date.parse(last.at)} label="Writing an answer" />}
            </>
          )}
          {researching && <p className="text-muted-foreground">Company research is still running. Answers use the post, the score and your resume until it finishes.</p>}
        </div>
        {/* Short windows with large text: the chat scrolls and this stays at its bottom, so Send is always on screen. */}
        <div className="sticky bottom-0 shrink-0 bg-card">
          {bar && <MessageBar />}
          {putBack && <p role="status" className="shrink-0 px-4 pt-1 text-[12.5px] text-mid">The question that wasn&apos;t sent is back in the box, above what you typed.</p>}
          {over > 0 && <p role="status" className="shrink-0 px-4 pt-1 text-[12.5px] text-lo">{over.toLocaleString('en-US')} {over === 1 ? 'character' : 'characters'} over the {CHAT_TEXT_MAX.toLocaleString('en-US')} limit.</p>}
          <div className="shrink-0 border-t px-4 py-3 [@media(height<480px)]:py-[4px]">
            {/* One box: the words, then Preview and Send under them; on a short window all on one row, Preview still the far one from Send. */}
            <div className={cn('rounded-lg border border-input has-[textarea:focus-visible]:border-ring has-[textarea:focus-visible]:ring-3 has-[textarea:focus-visible]:ring-ring/50 [@media(height<480px)]:flex [@media(height<480px)]:items-end', pv && 'bg-muted')}>
              <div className="relative min-w-0 flex-1">
                <Textarea
                  ref={input} aria-label="Message" rows={2} value={text} onChange={(e) => { setPv(false); setText(e.target.value); }} placeholder="Ask, or paste a question from the form"
                  // Under a preview it stays in place, unseen: the box keeps its height and the caret its place.
                  tabIndex={pv ? -1 : undefined} aria-hidden={pv || undefined} data-preview={pv || undefined} onFocus={() => setPv(false)}
                  // A block from a draft card is in: more room, so that all of it shows.
                  className={cn('block max-h-[min(11.5rem,30dvh)] min-h-9 min-w-0 resize-none border-0 bg-transparent pb-1 focus-visible:ring-0 dark:bg-transparent max-[840px]:text-base [@media(height<480px)]:max-h-[max(44px,15dvh)] [@media(height<480px)]:min-h-[44px] [@media(height<480px)]:text-base [@media(height<480px)]:py-[4px] [@media(height<360px)]:h-11 [@media(height<360px)]:[field-sizing:fixed]',
                    /^Question: /m.test(text) && text.includes('\nDraft: ') && 'max-h-[min(440px,55dvh)]', pv && 'pointer-events-none opacity-0')}
                  // A held Enter is one press: the one that left the preview must not send.
                  onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); if (!e.repeat) submit(text); } }}
                />
                {pv && (
                  <div
                    role="region" aria-label="Preview" tabIndex={0}
                    className={cn('absolute inset-0 overflow-auto rounded-lg px-2.5 pt-2 pb-1 text-base [overflow-wrap:anywhere] outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset md:text-sm max-[840px]:text-base [@media(height<480px)]:py-[4px] [@media(height<480px)]:text-base', ON_MUTED)}
                    onClick={(e) => { if (!(e.target as Element).closest('a, button') && !String(getSelection())) write(); }}
                    onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) { e.preventDefault(); write(); } }}
                  ><Previewed text={text} /></div>
                )}
              </div>
              <div className="flex items-center justify-between px-1 pb-1 [@media(height<480px)]:contents">
                {/* The place is kept with no words, so that nothing beside it moves when the icon comes. */}
                <span className="flex [@media(height<480px)]:order-first [@media(height<480px)]:w-[44px] [@media(height<480px)]:shrink-0">
                  {!!text.trim() && <Button variant="ghost" className={boxIcon} aria-label={pv ? 'Back to writing' : 'Preview'} title={pv ? 'Back to writing' : 'Preview'} onClick={(e) => { if (pv) return write(); e.currentTarget.focus(); setPv(true); }}>{pv ? <PencilIcon /> : <EyeIcon />}</Button>}
                </span>
                {answering
                  ? <Button key="stop" ref={stopRef} variant="outline" className={boxIcon} aria-label="Stop" title="Stop" onClick={(e) => {
                    // Refused, the box still takes the focus: left on Stop, the next Space would stop the answer.
                    if (tooSoon(e, sentAt.current, 500)) { input.current?.focus(); return refused(e.currentTarget); }
                    input.current?.focus();
                    if (live?.reading && !live.text && !live.calls.length && !busy) void stopWhenHeard(qc, jobId, () => stop.mutate());
                    else stop.mutate();
                  }}><SquareIcon /></Button>
                  : <Button key="send" className={boxIcon} aria-label="Send" title="Send" disabled={!canSend || !text.trim() || over > 0} onClick={(e) => {
                    if (tooSoon(e, endedAt.current, 500)) return refused(e.currentTarget);
                    if (e.detail > 0) sentAt.current = Date.now();
                    input.current?.focus();
                    submit(text);
                  }}><ArrowUpIcon /></Button>}
              </div>
            </div>
          </div>
        </div>
        <p role="status" data-said="" className="sr-only">{said}</p>
      </>}
      {gone && bar && <MessageBar />}
      <Dialog open={clearing} onOpenChange={(o) => { if (!o && !clear.isPending) { setClearing(false); clear.reset(); } }}>
        <DialogContent showCloseButton={false} onCloseAutoFocus={(e) => { e.preventDefault(); input.current?.focus(); }}>
          <DialogHeader>
            <DialogTitle>Clear this chat?</DialogTitle>
            <DialogDescription>{rows.length === 1 ? 'The one message' : `All ${rows.length} messages`} about {about} {rows.length === 1 ? 'is' : 'are'} deleted. This cannot be undone.</DialogDescription>
          </DialogHeader>
          {/* Confirmed: what is typed now is the next question. The dialog holds focus, so it has its own box for it. */}
          {sent && <textarea autoFocus aria-label="Your next question" className="sr-only" value={text} onFocus={(e) => e.currentTarget.setSelectionRange(e.currentTarget.value.length, e.currentTarget.value.length)} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }} />}
          {clear.error && <p role="alert" className="text-sm text-lo">{clear.error.message}</p>}
          <DialogFooter>
            <Button ref={keep} data-typed-past="" variant="ghost" className="pointer-coarse:h-11" disabled={clear.isPending} onClick={() => { setClearing(false); clear.reset(); }}>Keep it</Button>
            <Button variant="destructive" className="pointer-coarse:h-11" disabled={clear.isPending} onClick={() => { setSent(true); void clear.mutateAsync().then(() => setClearing(false), () => undefined).finally(() => setSent(false)); }}>Clear chat</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
