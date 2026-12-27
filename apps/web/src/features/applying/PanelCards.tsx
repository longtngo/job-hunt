import { ChevronDownIcon, ChevronRightIcon, MessageCirclePlusIcon } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { markOf, applyCopy, possessive, statusLabel, type ApplyDetails, type ApplyRunDetail, type FieldSource, type Question, type ReviewInfo, type SentField } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useAnswer, useApplyBasics, useApprove, useAttachFile, useAttaching, useConfirmSent, useControl, useDraftAgain, useEnqueue, type Enqueued, useJob, useOnce, useProfile, usePatchProfile, type ProfilePatch, useSetStatus } from '@/api/hooks';
import { clock, plural } from '@/lib/format';
import { dayLabel } from '@/lib/follow-up';
import { fullWake } from '../detail/snooze';
import { cn } from '@/lib/utils';
import { hold, useDrafts } from '@/lib/drafts';
import { Actions, Callout, Note, Row, TOUCH } from './ApplyPanel';
import { Clamp, Quoted, useQuoteIds } from '@/features/shared/Quoted';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { useCompact } from '@/lib/use-compact';
import { chatBlock } from '@/features/chat/live';
import { Spin } from './StepList';

interface PanelCardsProps {
  run: ApplyRunDetail;
  /** See what was sent: the job's Detail. */
  onOpenJob: (id: number) => void;
  onClose?: () => void;
  /** Change when it stops: Settings, Apply for me. */
  onSettings: () => void;
  /** Add a saved resume: Profile. */
  onProfile?: () => void;
  /** Put a question and its draft in that job's chat box. */
  onAddToChat?: (jobId: number, block: string) => void;
}

const ASK = 'grid grid-cols-[minmax(0,1fr)] gap-2 rounded-[9px] border border-mid bg-[color-mix(in_srgb,var(--mid-soft)_60%,var(--card))] p-3 text-sm';
const LABEL = 'text-xs font-bold tracking-[.05em] uppercase';
const LINK = 'h-auto p-0 text-xs underline';
const FIELD = 'h-auto max-sm:min-h-10 bg-card px-[9px] py-1.5 text-sm md:text-sm';

/** Where a sent value came from, as v3's table says it under the value. */
const SOURCE: Record<FieldSource, string> = {
  profile: 'your profile', 'resume-file': 'your resume', saved: 'saved answer', asked: 'you, this run', essay: 'drafted essay',
  'essay-edited': 'your edited draft', drafted: 'drafted by the agent', typed: 'you typed it', guess: 'unsure: guessed', loose: 'unsure: closest option',
  aimed: 'the agent left it', 'left-blank': 'you left it blank',
};

function Leave({ busy, onSkip, bare }: { busy: boolean; onSkip: () => void; bare?: boolean }) {
  const b = <Button variant="link" className={LINK} disabled={busy} onClick={onSkip}>leave it blank and stop before Submit</Button>;
  return bare ? b : <div className="text-xs text-muted-foreground">Or {b}</div>;
}

/** What a question aimed at an AI, or about your AI use, means for you. */
const AIM = {
  trap: ["Aimed at AI. The agent won't answer it.", 'Doing what it says may mark you as AI.'],
  'ai-use': ['Asks about AI use. Only you answer.', ''],
} as const;

function Lookups({ lookups, folders }: { lookups: number; folders: string[] }) {
  const [open, setOpen] = useState(false);
  const used = `Used ${plural(lookups, 'report lookup')}`;
  return (
    <>
      <Note>
        Drafted from your reports. Check it first.{' '}
        {/* No folder named: nothing to open, so plain words. */}
        {folders.length === 0 ? `${used}.` : (
          <Button variant="link" className={cn(LINK, 'min-h-6 align-baseline')} aria-expanded={open} onClick={() => setOpen(!open)}>{used}{open ? <ChevronDownIcon /> : <ChevronRightIcon />}</Button>
        )}
      </Note>
      {open && folders.length > 0 && <Note>{folders.join(', ')}</Note>}
    </>
  );
}

/** `late`: set when this card came where an answered one stood (press.ts gives its first press longer). */
function QuestionCard({ r, q, first, only, late, onAddToChat }: { r: ApplyRunDetail; q: Question; first: boolean; only: boolean; late?: string } & Pick<PanelCardsProps, 'onAddToChat'>) {
  const answer = useAnswer(r.id);
  const ctl = useControl(r.id);
  const again = useDraftAgain(r.id);
  const keptId = useId();
  const { once } = useOnce();
  // The parent keys this card by the draft, so a new draft replaces what the box shows.
  // Kept by run and question while the app is open: Expand, closing the run and another page all take the card away.
  const drafts = useDrafts<string>();
  const key = `answer:${r.id}:${q.fieldId}:${q.label}:${q.draft}`;
  const [v, setOwn] = useState(() => drafts.get(key) ?? q.draft ?? '');
  const setV = (text: string) => { hold(drafts, key, text, !!text.trim() && text !== (q.draft ?? '')); setOwn(text); };
  const [remember, setRemember] = useState(true);
  const busy = answer.isPending || ctl.isPending || again.isPending;
  // Text aimed at an AI in a multi-line box is the plain question card with that box: nothing was drafted and nothing redrafts.
  const essay = q.kind === 'essay' && !q.aim;
  const ids = useQuoteIds();
  const described = q.aim ? [ids.quote, ids.notice, ...(q.required ? [ids.why] : [])].join(' ') : undefined;
  // Essays, secret fields, voluntary questions and another person's section (rememberable false) are never remembered: no box, and the answer carries no remember.
  const keep = !essay && q.rememberable;
  const blank = !v.trim();
  // Your edit in the box (not the agent's draft, not empty) is what Draft again rewrites.
  const edited = !blank && v !== (q.draft ?? '');
  const label = first ? `The agent needs you · ${r.stepOf ? `page ${r.stepOf.n} of ${r.stepOf.m}` : `page ${r.page}`}` : 'Also on this page';
  const sent = () => drafts.delete(key);
  const use = () => once('use', () => answer.mutateAsync(keep ? { fieldId: q.fieldId, value: v, remember } : { fieldId: q.fieldId, value: v }).then(sent));
  const skip = () => once('skip', () => answer.mutateAsync({ fieldId: q.fieldId, skip: true }).then(sent));
  // One question: its button is the card's main action, in the bar. More: each keeps its own beside its box, the first one filled.
  const useBtn = <Button key="use" data-typed-past="" data-late={late} variant={first ? 'default' : 'outline'} disabled={busy || blank} onClick={use}>Use this answer</Button>;
  if (essay) return (
    <div className={ASK} data-late={late} data-card={late}>
      <div className={cn(LABEL, 'text-mid')}>{label}</div>
      <b className="[overflow-wrap:anywhere]">{q.label}</b>
      {q.context && <Note>{q.context}</Note>}
      <Textarea aria-label="Draft answer" aria-describedby={again.data?.drafted === false ? keptId : undefined} className={cn(FIELD, 'min-h-[70px] resize-y')} value={v} readOnly={again.isPending} onChange={(e) => setV(e.target.value)} />
      {q.draft && q.lookups > 0 && <Lookups lookups={q.lookups} folders={q.folders} />}
      <Note>{!q.draft ? 'No draft yet. Write one, Draft again, or Add to chat. ' : q.lookups === 0 && 'Drafted from your resume and the job post. Edit it or write your own; Redraft from my edit polishes what you wrote. '}Essays are not remembered; each job gets its own.</Note>
      {only && <Actions>{useBtn}</Actions>}
      <Row>{!only && useBtn}<Button size="sm" variant="outline" disabled={busy} onClick={() => once('again', () => again.mutateAsync(edited ? { fieldId: q.fieldId, mine: v } : { fieldId: q.fieldId }).then((a) => { if (a?.drafted !== false) sent(); }))}>{edited ? 'Redraft from my edit' : 'Draft again'}</Button>{onAddToChat && <Button size="sm" variant="outline" onClick={() => onAddToChat(r.jobId, chatBlock(q.label, v))}><MessageCirclePlusIcon />Add to chat</Button>}</Row>
      {again.data?.drafted === false && <p id={keptId} role="alert" className="text-xs text-lo">Couldn&apos;t draft a new answer; your earlier draft is kept.</p>}
      {!q.required && <Leave busy={busy} onSkip={skip} />}
    </div>
  );
  return (
    <div className={ASK} data-late={late} data-card={late}>
      <div className={cn(LABEL, 'text-mid')}>{label}</div>
      {q.aim ? (
        <>
          <div className="grid grid-cols-[minmax(0,1fr)] gap-1">
            <Quoted from="The form asks:" text={q.label} of="form question" ids={ids} />
            <div id={ids.notice} className="text-sm font-semibold text-mid">{AIM[q.aim][0]}{AIM[q.aim][1] && <span className="block font-normal">{AIM[q.aim][1]}</span>}</div>
          </div>
          {q.required && <div id={ids.why} className="text-xs text-muted-foreground">The form requires an answer.</div>}
          {q.context && <Note>{q.context}</Note>}
        </>
      ) : <div><b className="[overflow-wrap:anywhere]">{q.label}</b>{q.context && <Note>{q.context}</Note>}</div>}
      <Row>
        {q.kind === 'choice'
          ? (
            <select aria-label="Your answer" aria-describedby={described} className={cn('w-full max-w-full min-w-0 flex-[1_1_160px] rounded-lg border border-input', FIELD)} value={v} onChange={(e) => setV(e.target.value)}>
              {/* The site's own placeholder when it has one, never both. */}
              <option value="">{q.placeholder ?? 'Choose one'}</option>
              {q.options.map((o) => <option key={o} value={o}>{o}</option>)}
            </select>
          )
          : q.kind === 'essay'
            ? <Textarea aria-label="Your answer" aria-describedby={described} className={cn(FIELD, 'min-h-[70px] flex-[1_1_100%] resize-y')} value={v} onChange={(e) => setV(e.target.value)} />
            : <Input aria-label="Your answer" aria-describedby={described} className={cn('min-w-0 flex-[1_1_160px]', FIELD)} value={v} onChange={(e) => setV(e.target.value)} />}
        {only ? <Actions>{useBtn}</Actions> : useBtn}
      </Row>
      {keep && (
        <label className="flex items-start gap-[7px] text-xs">
          <input type="checkbox" className="mt-0.5" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Remember for next time (Settings, Application answers)
        </label>
      )}
      <div className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
        Or <Button variant="link" className={LINK} disabled={busy} onClick={() => once('take', () => ctl.mutateAsync(true))}>take control and type it yourself</Button> ·{' '}
        <Leave busy={busy} onSkip={skip} bare />
      </div>
    </div>
  );
}

function TurnCard({ r }: { r: ApplyRunDetail }) {
  const ctl = useControl(r.id);
  const { once } = useOnce();
  const t = r.turn;
  // A turn this build does not know (or none) reads as stuck: Take control is always the way on.
  const c = (t && t !== 'question' && applyCopy.turn[t]) || applyCopy.turn.stuck;
  return (
    <div className="grid gap-2 rounded-[9px] border border-blue-600 bg-blue-50/70 p-3 text-sm dark:border-blue-400 dark:bg-blue-950/40">
      <div className={cn(LABEL, 'text-blue-700 dark:text-blue-300')}>{t ? applyCopy.turn.label(t) : 'Your turn'}</div>
      <div><b>{typeof c.title === 'function' ? c.title(r.company ?? '') : c.title}</b><Note>{c.note}</Note></div>
      <Actions><Button key="turn" disabled={ctl.isPending} onClick={() => once('take', () => ctl.mutateAsync(true))}>Take control</Button></Actions>
    </div>
  );
}

/** Sent fields as v3's table: label (with its MARKED pill), value and where it came from. Values are text; a secret reads "(hidden)". */
/** `plain`: on the job's record, rows are not tinted; only the word is marked. */
export function Fields({ fields, plain }: { fields: SentField[]; plain?: boolean }) {
  return (
    <table className="w-full border-collapse text-xs">
      <tbody>
        {fields.map((f, i) => {
          const m = markOf(f.source);
          // A field left for its AI text or your AI use: its label is the form's words, quoted, and it may hold nothing.
          const left = f.source === 'aimed' || f.source === 'left-blank';
          const pill = m && <span className="rounded-full bg-mid-soft px-[7px] py-px text-xs font-semibold whitespace-nowrap text-mid">{m}</span>;
          return (
            <tr key={i} data-marked={m ?? undefined} className={cn(m && !plain && 'bg-[color-mix(in_srgb,var(--mid-soft)_60%,transparent)]')}>
              <td className="w-[38%] border-t px-1.5 py-[5px] align-top [overflow-wrap:anywhere] text-muted-foreground">
                {left ? <span className="grid grid-cols-[minmax(0,1fr)]"><Clamp as="span" text={f.label} of="form question" /><span>{pill}</span></span> : <>{f.label}{pill && <> {pill}</>}</>}
              </td>
              <td className={cn('border-t px-1.5 py-[5px] align-top whitespace-pre-wrap [overflow-wrap:anywhere]', m === 'you answered' && 'font-semibold')}>
                {left && !f.value ? '(left blank)' : f.value}<span className="block text-xs font-normal text-muted-foreground">{f.you && !f.value ? SOURCE['left-blank'] : f.source === 'aimed' && f.value ? 'on the form' : (SOURCE[f.source] ?? f.source)}</span>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
const Summary = ({ children }: { children: React.ReactNode }) => <summary className="cursor-pointer text-sm font-semibold">{children}</summary>;

/** Sending asks first. The dialog's own button waits a moment too, and goes if the page under it changes: the send names no page. */
function Send({ label, company, page, busy, onSend }: { label: string; company: string; page: string; busy: boolean; onSend: (page: string) => void }) {
  const compact = useCompact();
  const [asked, setAsked] = useState<string | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const sent = useRef(false);
  const changed = asked !== null && asked !== page;
  return (
    <>
      <Button key="send" data-typed-past="" disabled={busy} onClick={() => setAsked(page)}>{label}…</Button>
      <Dialog open={asked !== null} onOpenChange={(o) => { if (!o) setAsked(null); }}>
        <DialogContent showCloseButton={false} className={cn(compact && TOUCH)} data-guard data-sig={`${asked}|${changed}`}
          // Never a button: a second Enter must not answer the question.
          onOpenAutoFocus={(e) => { e.preventDefault(); title.current?.focus(); }}
          onCloseAutoFocus={(e) => { if (!sent.current) return; sent.current = false; e.preventDefault(); document.querySelector<HTMLElement>('[data-run-title]')?.focus(); }}>
          <DialogTitle ref={title} tabIndex={-1} className="leading-6 [overflow-wrap:anywhere] outline-none">{label === applyCopy.review.submit ? 'Send this application to' : 'Send this page to'} {company}?</DialogTitle>
          <DialogDescription>{changed ? 'The page changed while this was open. Close this and check it again.' : 'It goes to the employer right away and cannot be taken back.'}</DialogDescription>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" className="h-9" data-typed-past="" onClick={() => setAsked(null)}>Keep checking</Button>
            {!changed && <Button className="h-9" data-typed-past="" disabled={busy} onClick={() => { sent.current = true; setAsked(null); onSend(asked!); }}>{label}</Button>}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

function ReviewCard({ r, review, onSettings }: { r: ApplyRunDetail; review: ReviewInfo; onSettings: () => void }) {
  const approve = useApprove(r.id);
  const ctl = useControl(r.id);
  const { once } = useOnce();
  const c = applyCopy.review;
  const co = r.company ?? '';
  const busy = approve.isPending || ctl.isPending;
  const button = review.final ? c.submit : c.send;
  const reason = { always: c.reasons.always, skipped: c.reasons.skipped, answered: c.reasons.answered(review.answered, review.guessed), first: c.reasons.first(co, r.host ?? ''), unread: c.reasons.unread, aimed: c.reasons.aimed }[review.reason];
  const pages = [...new Set(review.sentBefore.map((f) => f.page))];
  const traps = [...review.sentBefore, ...review.fields].filter((f) => f.source === 'aimed');
  const line = r.postLine;
  const reminders = traps.length > 0 || !!line;
  // With more to read above it, what sending means comes last, next to the buttons.
  const after = reminders || !!review.requiredBlank;
  const tail = <>{c.tail(co)} <Button variant="link" className={LINK} onClick={onSettings}>{c.link}</Button></>;
  return (
    <>
      <div className="grid gap-2 rounded-[9px] border border-primary bg-card p-3 text-sm">
        <div className={cn(LABEL, 'text-primary')}>{c.label(co)}</div>
        <div>
          <b>{c.bold(review.fields.filter((f) => markOf(f.source)).length, button)}</b>
          <Note>{reason && `${reason} `}{!after && tail}</Note>
          {review.requiredBlank && <Note>{c.requiredBlank}</Note>}
          {review.unread.length > 0 && <Note>{c.unread(review.unread)}</Note>}
        </div>
        {reminders && (
          <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
            {traps.map((f, i) => (
              <div key={`${f.page}:${i}:${f.label}`} className="grid grid-cols-[minmax(0,1fr)] gap-1">
                <Quoted from="The form asks:" text={f.label} of="form question" />
                <div className="text-sm font-semibold text-mid">Aimed at AI. {f.value ? 'This is on the form.' : f.you ? 'You left it blank.' : 'The agent left it blank.'}</div>
              </div>
            ))}
            {line && (
              <div className="grid grid-cols-[minmax(0,1fr)] gap-1">
                <Quoted from="The job post says:" text={line.quote} of="job post line" rule={line.kind === 'ai' ? 'border-mid' : 'border-border'} />
                <div className={cn('text-sm font-semibold', line.kind === 'ai' && 'text-mid')}>{line.kind === 'ai' ? 'Only AI is asked. The agent left it out.' : 'Not added. Take control to mention it.'}</div>
              </div>
            )}
          </div>
        )}
        {after && <Note>{tail}</Note>}
        <Row><Button variant="outline" disabled={busy} onClick={() => once('take', () => ctl.mutateAsync(true))}>{c.take}</Button></Row>
        {/* The server names the page it is waiting on: what is sent is what was asked about, or nothing. */}
        <Actions><Send label={button} company={co} page={review.key ?? `${r.id}:${JSON.stringify(review)}`} busy={busy} onSend={(page) => once('send', () => approve.mutateAsync(review.key ? page : undefined))} /></Actions>
      </div>
      {/* Review at the end: what earlier pages already sent, read-only, by page (none under per-page review). */}
      {pages.length > 0 && (
        <details>
          <Summary>{c.before(review.sentBefore.length)}</Summary>
          {pages.map((p) => (
            <section key={p} aria-label={`Page ${p}`} className="mt-1.5">
              <h4 className="text-xs font-semibold text-muted-foreground">Page {p}</h4>
              <Fields fields={review.sentBefore.filter((f) => f.page === p)} />
            </section>
          ))}
        </details>
      )}
      <details open>
        <Summary>{c.table(review.fields.length)}</Summary>
        <Fields fields={review.fields} />
      </details>
    </>
  );
}

function Submitted({ r, onOpenJob, onClose }: { r: ApplyRunDetail } & Omit<PanelCardsProps, 'run' | 'onSettings'>) {
  const job = useJob(r.jobId).data;
  const qc = useQueryClient();
  // Silent: the server's refusal (past the undo window) shows on the card, not as a toast.
  const undo = useSetStatus({ silent: true });
  const { once } = useOnce();
  // Words that end in a period take no second one after the closing quote.
  const said = r.record?.confirmation ? `${possessive(r.company ?? '')} page said "${r.record.confirmation}"${r.record.confirmation.endsWith('.') ? '' : '.'} ` : '';
  // Snoozed from To decide when the send was confirmed: the move to To decide put the snooze back (the server undoes by the event's record), and there is no move left to undo.
  const snoozed = job?.status === 'snoozed';
  const at = job?.status;
  // The server says whether the send's move is still the job's newest (and the job not archived); the job has to be in Applied too, so nothing shows before it loads.
  // undoableForMs is what was left when the server built the response: timed from its arrival on this clock, never against a server timestamp. The card hides Undo when it runs out, with no click.
  const [, rerender] = useState(0); // the timer's only job: re-render, so canUndo re-reads the clock
  const seen = useMemo(() => Date.now(), [r]); // eslint-disable-line react-hooks/exhaustive-deps -- when the card got this run, if the query has no arrival time
  const arrived = qc.getQueryState(['apply', 'runs', r.id])?.dataUpdatedAt || seen;
  useEffect(() => {
    const left = arrived + (r.undoableForMs ?? 0) - Date.now();
    if (left <= 0) return;
    const t = setTimeout(() => rerender((n) => n + 1), left);
    return () => clearTimeout(t);
  }, [arrived, r.undoableForMs]);
  const canUndo = at === 'applied' && arrived + (r.undoableForMs ?? 0) > Date.now(); // checked in render too: a run cached long ago shows nothing, even for the commit before the effect runs
  // The job moved or was archived/unarchived (here or elsewhere): a refusal shown belongs to the move before, and the run (not polled once submitted) is read again for undoableForMs and jobBack.
  const archived = job?.archived;
  useEffect(() => { undo.reset(); if (at) void qc.invalidateQueries({ queryKey: ['apply'] }); }, [at, archived]); // eslint-disable-line react-hooks/exhaustive-deps -- reset and qc are stable
  // The line is read from where the job is now; before it loads, from the run.
  const moved = snoozed ? `The job is snoozed${job?.snoozeUntil ? ` until ${fullWake(new Date(job.snoozeUntil))}` : ' with no wake date'}.`
    : r.jobBack && (!at || at === 'ingested') ? 'The job is back in the Inbox.'
      : at && at !== 'applied' ? `The job is now in ${statusLabel(at)}.`
        : `The job moved to Applied${job?.followUpOn ? ` with a follow-up on ${dayLabel(job.followUpOn, false)}` : ''}.`;
  return (
    <>
      <Callout tone="hi"><b>Submitted at {r.endedAt ? clock(r.endedAt) : ''}.</b> {said}{moved}</Callout>
      <Actions><Button key="sent" onClick={() => onOpenJob(r.jobId)}>See what was sent</Button></Actions>
      {onClose && <Row><Button variant="outline" onClick={onClose}>Close</Button></Row>}
      {undo.error && <p role="alert" className="text-xs text-lo">{undo.error.message}</p>}
      {/* At the far end: "Yes, it was sent" stood at the near end, and more taps there must undo nothing. */}
      {canUndo && (
        <div className="grid justify-items-end gap-1 text-right">
          <Button variant="ghost" disabled={undo.isPending} onClick={() => once('undo', async () => { await undo.mutateAsync({ id: r.jobId, status: 'ingested', from: 'applied' }); })}>Undo the move to Applied</Button>
          <Note>Undo only moves the card back; the application itself was sent.</Note>
        </div>
      )}
    </>
  );
}

function ConfirmCard({ r }: { r: ApplyRunDetail }) {
  const confirm = useConfirmSent(r.id);
  const { once } = useOnce();
  const c = applyCopy.confirm;
  return (
    <div className={ASK}>
      <div><b>{c.title}</b><Note>{c.note}</Note></div>
      {/* A yes-or-no question has its answers under it, on a phone too. */}
      <Row>
        <Button data-typed-past="" disabled={confirm.isPending} onClick={() => once('yes', () => confirm.mutateAsync(true))}>{c.yes}</Button>
        <Button variant="outline" data-typed-past="" disabled={confirm.isPending} onClick={() => once('no', () => confirm.mutateAsync(false))}>{c.no}</Button>
      </Row>
    </div>
  );
}

/** While you have control: the essay drafts the agent wrote, read-only, each with Copy (paste in the page sends it). */
function Drafts({ drafts }: { drafts: ApplyRunDetail['drafts'] }) {
  const [copied, setCopied] = useState<number | null>(null);
  const copy = (i: number, text: string) => void navigator.clipboard?.writeText(text).then(() => setCopied(i), () => undefined);
  return (
    <>
      {drafts.map((d, i) => (
        <div key={d.label} className={ASK}>
          <div className={cn(LABEL, 'text-mid')}>Agent's draft</div>
          <b className="[overflow-wrap:anywhere]">{d.label}</b>
          <Textarea aria-label={`Draft: ${d.label}`} readOnly className={cn(FIELD, 'min-h-[70px] resize-y')} value={d.text} />
          <Row><Button size="sm" variant="outline" onClick={() => copy(i, d.text)}>{copied === i ? 'Copied' : 'Copy'}</Button></Row>
        </div>
      ))}
      <Note>Copy a draft, click the field in the page and paste.</Note>
    </>
  );
}

/** The file the run asks for (a chooser you opened on the page, or a needs-file stop): your saved resume, a file from your computer, or Cancel for the page's. */
export function FileAskCard({ r, onProfile }: { r: ApplyRunDetail; onProfile?: () => void }) {
  // Keyed by the ask's seq: a new chooser click is a new card, so Cancel and a refusal belong to the ask they were made on.
  return r.ask ? <FileAskBody key={r.ask.seq} r={r} ask={r.ask} onProfile={onProfile} /> : null;
}

function FileAskBody({ r, ask, onProfile }: { r: ApplyRunDetail; ask: NonNullable<ApplyRunDetail['ask']>; onProfile?: () => void }) {
  const attach = useAttachFile(r.id);
  // From the mutation cache, not this card: a remount (a panel mode change) mid-upload keeps the buttons off.
  const busy = useAttaching(r.id);
  const pick = useRef<HTMLInputElement>(null);
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;
  // The stop's own ask: no Cancel, so it never loses its heading and Try again. A page's ask is the page's, even on a stopped run you control.
  const stop = ask.from === 'stop';
  const refused = attach.data?.result === 'refused' ? attach.data.reason : null;
  const saved = ask.resume && r.savedResume;
  return (
    <div className={ASK}>
      <div><b>{stop ? `${ask.label} needs a file.` : `The page asked for a file for ${ask.label}.`}</b></div>
      {busy && <Note><Spin /> Uploading…</Note>}
      {refused && <p role="alert" className="text-xs text-lo">{refused}</p>}
      {attach.error && <p role="alert" className="text-xs text-lo">{attach.error.message}</p>}
      <Row>
        {saved && (
          <Button size="sm" title={r.savedResume ?? undefined} className="max-w-full min-w-0 shrink" disabled={busy} onClick={() => attach.mutate('saved')}>
            <span className="min-w-0 truncate">Use my saved resume ({r.savedResume})</span>
          </Button>
        )}
        <Button size="sm" variant={saved ? 'outline' : 'default'} disabled={busy} onClick={() => pick.current?.click()}>{refused ? 'Choose another file…' : 'Choose a file…'}</Button>
        {!stop && <Button size="sm" variant="ghost" disabled={busy} onClick={() => setDismissed(true)}>Cancel</Button>}
        <input ref={pick} type="file" hidden tabIndex={-1} aria-label={`File for ${ask.label}`} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) attach.mutate(f); }} />
      </Row>
      {ask.resume && !r.savedResume && <Note>You have no saved resume. Add one in <Button variant="link" className={LINK} onClick={onProfile}>Settings, Resume and preferences</Button>, or choose a file from your computer.</Note>}
      {!stop && <Note>The file goes into the page for you. The agent stays paused: click Hand back when you want it to carry on.</Note>}
    </div>
  );
}

/** The run's cards for questions, your turn, review, submitted and confirm (ApplyPanel's StateCard has the rest); only the drafts while you have control. */
export function PanelCards(p: PanelCardsProps): React.JSX.Element | null {
  const { run: r } = p;
  // How many times a question has left the screen (answered, here or elsewhere): what stands there now is a later card.
  const asked = useRef<{ ids: string[]; gone: number }>({ ids: [], gone: 0 });
  const ids = r.questions.map((q) => `${q.fieldId}:${q.label}`);
  if (asked.current.ids.some((id) => !ids.includes(id))) asked.current.gone++;
  asked.current.ids = ids;
  const { gone } = asked.current;
  if (r.state === 'submitted') return <Submitted r={r} onOpenJob={p.onOpenJob} onClose={p.onClose} />;
  if (r.state === 'confirm') return <ConfirmCard r={r} />;
  if (r.control === 'user') {
    // A page's file request shows while you control the run, stopped or not (a stopped run you do not control gets the stop's card).
    const file = r.ask?.from === 'page' ? <FileAskCard r={r} onProfile={p.onProfile} /> : null;
    return file || r.drafts.length ? <>{file}{r.drafts.length ? <Drafts drafts={r.drafts} /> : null}</> : null;
  }
  if (r.state === 'review' && r.review) return <ReviewCard r={r} review={r.review} onSettings={p.onSettings} />;
  if (r.state !== 'waiting') return null;
  if (r.questions.length) return <>{r.questions.map((q, i) => <QuestionCard key={`${q.fieldId}:${q.label}:${q.draft}`} r={r} q={q} first={i === 0} only={r.questions.length === 1} late={gone ? `${r.id}:${q.fieldId}:${q.label}:${gone}` : undefined} onAddToChat={p.onAddToChat} />)}</>;
  // A question turn whose questions are all answered is about to go on: nothing to show.
  return r.turn === 'question' ? null : <TurnCard r={r} />;
}

const BASICS = [['fullName', 'Full name'], ['email', 'Email'], ['phone', 'Phone'], ['city', 'City']] as const;
type Basics = Record<(typeof BASICS)[number][0], string>;
export const SKIP: Record<string, string> = {
  'copy-applied': 'a copy of a job you already applied to',
  'not-in-inbox': 'the job is no longer in the Inbox', 'already-submitted': 'you already applied through the agent', 'no-url': 'the job has no link to apply on',
  'url-refused': "the agent doesn't open this job's link", open: 'the agent is already applying for this job',
};
export const skippedText = (skipped: { why: string }[]) => [...new Set(skipped.map((s) => SKIP[s.why] ?? 'the queue did not take it'))].join('; ') || 'the queue did not take it';

function BasicsForm({ jobIds, start, onStarted, onCancel, apply }: { start: Basics; apply: ApplyDetails | undefined } & MissingBasicsProps) {
  const [v, setV] = useState(start);
  const [opened] = useState(() => ({ start, apply })); // what the card showed, whatever the profile says since
  const [skipped, setSkipped] = useState<string | null>(null);
  const put = usePatchProfile();
  const enqueue = useEnqueue();
  const busy = put.isPending || enqueue.isPending;
  const { once } = useOnce();
  // Every job in one request (the server orders and skips); any queued is a start, and the caller reports the refusals.
  const go = async () => {
    setSkipped(null);
    const res = await enqueue.mutateAsync(jobIds);
    if (res.queued.length) onStarted(res);
    else setSkipped(skippedText(res.skipped));
  };
  const save = () => {
    // Only what you changed, and what the resume suggested and you kept (not stored yet). A cleared one is unset.
    const next: NonNullable<ProfilePatch['apply']> = { basicsConfirmed: true };
    for (const [k] of BASICS) {
      const s = v[k].trim();
      const kept = opened.apply?.[k];
      if (s !== (kept ?? '') && (s !== opened.start[k] || !kept)) next[k] = s || null;
    }
    once('save', async () => { await put.mutateAsync({ apply: next }); await go(); });
  };
  return (
    <div className={ASK}>
      <div className={cn(LABEL, 'text-mid')}>Before the agent starts</div>
      <div><b>Your application details are not set up yet.</b> Forms ask for these on almost every application. Read from your resume; check them once.</div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(170px,1fr))] gap-2">
        {BASICS.map(([k, name]) => (
          <label key={k} className="grid gap-1 text-sm font-medium">
            {name}
            <Input className={cn(FIELD, !v[k].trim() && 'border-mid')} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} />
          </label>
        ))}
      </div>
      <Note>Work authorization, sponsorship, employment status and the voluntary questions (gender, race, veteran, disability) are in Settings, Application answers. Left blank, the agent asks you when a form needs one.</Note>
      <Row>
        <Button disabled={busy} onClick={save}>Save and start</Button>
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
      </Row>
      {put.error && <p role="alert" className="text-xs text-lo">{put.error.message}</p>}
      {skipped && <p role="alert" className="text-xs text-lo">Couldn&apos;t start: {skipped}.</p>}
    </div>
  );
}

interface MissingBasicsProps { jobIds: number[]; onStarted: (res: Enqueued) => void; onCancel: () => void }
/** Shown before the first Apply for me while `profile.apply.basicsConfirmed` is not true: the four basics, kept details first, else the resume's. */
export function MissingBasics(p: MissingBasicsProps): React.JSX.Element {
  const basics = useApplyBasics();
  const profile = useProfile();
  // No profile read, no save (the card compares with the kept details), and the server refuses a start without confirmed details.
  if (profile.isError)
    return (
      <div className={ASK}>
        <div className={cn(LABEL, 'text-mid')}>Before the agent starts</div>
        <p role="alert" className="text-xs text-lo">{profile.error.message}</p>
        <Row>
          <Button onClick={() => void profile.refetch()}>Retry</Button>
          <Button variant="ghost" onClick={p.onCancel}>Cancel</Button>
        </Row>
      </div>
    );
  if (basics.isPending || profile.isPending) return <div className={ASK}><div className={cn(LABEL, 'text-mid')}>Before the agent starts</div><Note>Loading…</Note></div>;
  const apply = profile.data?.apply;
  const start = Object.fromEntries(BASICS.map(([k]) => [k, apply?.[k] ?? basics.data?.[k] ?? ''])) as Basics;
  return <BasicsForm {...p} start={start} apply={apply} />;
}
