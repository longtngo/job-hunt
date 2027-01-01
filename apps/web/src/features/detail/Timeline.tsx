import { Fragment, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ChevronRightIcon } from 'lucide-react';
import { copy, statusLabel, type JobDetail, type SentAnswer, type SentForm } from '@jh/shared';
import { useAnswerSent, useReopenSent } from '@/api/hooks';
import { Button } from '@/components/ui/button';
import { outcomeWord } from '@/lib/company';
import { clock, dateTime, isWeb, plural, shortDate } from '@/lib/format';
import { ApplicationSent } from './ApplicationSent';
import { SentNav } from './sent-nav';

const LINK = 'h-auto min-h-7 p-0 px-1 underline compact:min-h-11';
const same = (a: { at: string }, b: { at: string }) => a.at.localeCompare(b.at);

type Entry = JobDetail['timeline'][number];
/** One line of the timeline; `form` and `run`: what went out with it, opened from it. */
type Line = { k: string; at: string; words: ReactNode; form?: SentForm; run?: number; resume?: true };

/** What a move says: "Moved to Applied: sent by you", or the note on it. */
function moveWords(d: JobDetail, e: Entry, by?: string): ReactNode {
  if (e.closed) return e.note ?? copy.closedPost.group;
  // "duplicate" is the app's word on the move of a copy (yours with "Same job", or the AI's), never shown.
  if (e.toStatus === 'done' && e.note === 'duplicate') return 'Same job as another';
  const to = e.fromStatus ? `Moved to ${statusLabel(e.toStatus)}` : d.byHand ? copy.addedByHand : copy.linkAdded;
  const outcome = e.outcome && ` (${e.outcome === 'Abandoned' ? (e === d.timeline.filter((x) => x.toStatus === 'done').at(-1) ? outcomeWord({ ...d, outcome: e.outcome }) || 'Set aside' : 'Passed') : e.outcome})`;
  return <>{to}{outcome}{by && `: ${by}`}{e.note && `${by ? '. ' : ': '}${e.note}`}</>;
}

function linesOf(d: JobDetail): Line[] {
  const forms = new Map(d.sentForms?.map((f) => [f.id, f]));
  const runs = new Set(d.applyRecords?.map((r) => r.runId));
  const moves = d.timeline.map((e, i): Line => {
    const form = e.form === undefined ? undefined : forms.get(e.form);
    const run = e.run !== undefined && runs.has(e.run) ? e.run : undefined;
    const by = form ? (form.by === 'user' ? 'you said it was sent' : 'sent by you') : run !== undefined ? 'sent by the app' : undefined;
    return { k: `move${i}`, at: e.at, words: moveWords(d, e, by), form, run, ...(e.resumeSent && { resume: true }) };
  });
  const told = new Set(moves.flatMap((l) => l.form?.id ?? [])), ran = new Set(moves.flatMap((l) => l.run ?? []));
  const more: Line[] = [
    ...(d.sentForms ?? []).filter((f) => !told.has(f.id)).map((f) => ({ k: `form${f.id}`, at: f.at, form: f, words: f.state === 'open' ? 'Submitted the form, not confirmed' : 'Submitted the form again' })),
    ...(d.applyRecords ?? []).filter((r) => !ran.has(r.runId)).map((r) => ({ k: `run${r.runId}`, at: r.at, run: r.runId, words: 'Sent by the app' })),
  ].sort(same);
  // Among the moves, which keep their own order: each goes after the last one that is not later.
  const out = [...moves];
  for (const l of more) out.splice(out.map((m) => m.at.localeCompare(l.at) <= 0).lastIndexOf(true) + 1, 0, l);
  return out;
}

/** `onSent`: shows the resume that went out with a move (backlog 249). `onOpenRun`: a run's step log. */
export function Timeline({ d, onSent, onOpenRun }: { d: JobDetail; onSent?: () => void; onOpenRun: (runId: number, jobId: number) => void }) {
  const nav = useContext(SentNav);
  const ask = nav.show?.job === d.id ? nav.show : null;
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const list = useRef<HTMLUListElement>(null);
  const base = useId();
  const lines = linesOf(d);
  const keyOf = (l: Line) => (l.form ? `form${l.form.id}` : `run${l.run}`);
  const toggle = (k: string) => setOpen((s) => { const n = new Set(s); if (!n.delete(k)) n.add(k); return n; });
  // "See what was sent", from the extension or a run: that line, open. Without one named, the newest.
  useEffect(() => {
    if (!ask) return;
    const at = lines.filter((l) => l.form || l.run !== undefined);
    const l = at.find((x) => (ask.form !== undefined ? x.form?.id === ask.form : ask.run !== undefined ? x.run === ask.run : false)) ?? (ask.form === undefined && ask.run === undefined ? at.at(-1) : undefined);
    nav.shown();
    if (!l) return;
    setOpen((s) => new Set(s).add(keyOf(l)));
    requestAnimationFrame(() => {
      const b = list.current?.querySelector<HTMLElement>(`[data-sent="${keyOf(l)}"]`);
      b?.scrollIntoView?.({ block: 'start' });
      b?.focus({ preventScroll: true });
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once per ask; the lines are those of this render
  }, [ask]);
  return (
    <ul ref={list} className="my-1">
      {lines.map((l) => {
        const has = l.form !== undefined || l.run !== undefined;
        const k = keyOf(l), on = has && open.has(k), id = `${base}${k}`;
        const words = `${on ? 'Hide' : 'Show'} what ${l.form?.state === 'open' ? 'you submitted' : 'was sent'}`;
        const run = d.applyRecords?.find((r) => r.runId === l.run);
        return (
          <li key={l.k} className="py-1">
            <div className="flex flex-row-reverse items-baseline gap-3">
              <time className="shrink-0 text-muted-foreground">{shortDate(l.at)}</time>
              <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3">
                <span className="min-w-0 wrap-anywhere">{l.words}{l.resume && onSent && !l.form && <> <Button variant="link" className={LINK} onClick={onSent}>{has ? 'See the resume' : 'See what you sent'}</Button></>}</span>
                {has && <Button variant="link" data-sent={k} className={LINK} aria-expanded={on} aria-controls={on ? id : undefined} aria-label={`${words}, ${shortDate(l.at)}`} onClick={() => toggle(k)}>{words}</Button>}
              </span>
            </div>
            {on && <div id={id} className="my-1.5">{l.form ? <Record f={l.form} onSent={l.resume ? onSent : undefined} /> : run && <ApplicationSent jobId={d.id} sent={run} onOpenRun={onOpenRun} />}</div>}
          </li>
        );
      })}
    </ul>
  );
}

const byWhom = (a: SentAnswer) => (a.from === 'ai' ? (a.changed ? 'written by AI, changed by you' : 'written by AI') : null);

/** What you sent yourself, as the form held it when you pressed Submit (backlog 287). */
/** `onSent`: to the kept copy of the resume that went with it. */
function Record({ f, onSent }: { f: SentForm; onSent?: () => void }) {
  const full = f.answers.filter((a) => a.value);
  const long = full.filter((a) => a.long), details = full.filter((a) => !a.long && a.from === 'details' && !a.changed);
  const short = full.filter((a) => !long.includes(a) && !details.includes(a)), empty = f.answers.filter((a) => !a.value);
  const changed = f.answers.filter((a) => a.changed).length;
  return (
    <section aria-label={f.state === 'open' ? 'The form you submitted' : 'Application sent by you'} className="@container grid grid-cols-[minmax(0,1fr)] gap-2.5 rounded-lg bg-background p-4 max-[840px]:p-3">
      <p className="text-xs wrap-anywhere text-muted-foreground">
        {f.state === 'open' ? 'Submitted' : 'Sent'} from {isWeb(f.pageUrl) ? <a href={f.pageUrl} target="_blank" rel="noopener noreferrer" className="text-primary underline">{f.host}</a> : f.host} · {clock(f.at)} · {plural(full.length, 'answer')}
        {f.file && <> · {onSent ? <button type="button" aria-label={`See the resume you sent, ${f.file}`} className="text-primary underline" onClick={onSent}>{f.file}</button> : f.file}</>}
        {changed > 0 && ` · you changed ${changed}`}
      </p>
      {long.map((a, i) => <Essay key={i} a={a} />)}
      {short.length > 0 && <Answers rows={short} />}
      {(details.length > 0 || empty.length > 0) && (
        <div>
          {details.length > 0 && <Fold title={`${details.length} from your details`}><Answers rows={details} /></Fold>}
          {empty.length > 0 && <Fold title={`${empty.length} left empty`}><Answers rows={empty} /></Fold>}
        </div>
      )}
      {f.selfId > 0 && <p className="text-xs text-muted-foreground">{f.selfId === 1 ? '1 self-ID answer is not kept.' : `${f.selfId} self-ID answers are not kept.`}</p>}
    </section>
  );
}

function Essay({ a }: { a: SentAnswer }) {
  const text = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  useEffect(() => {
    const el = text.current!;
    const measure = () => { if (!open) setCut(el.scrollHeight > el.clientHeight + 1); };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [open, a.value]);
  const word = open ? 'Show less' : 'Show all';
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-1 border-t pt-2.5">
      <h4 className="font-semibold wrap-anywhere">{a.label}</h4>
      <p ref={text} className={open ? 'wrap-anywhere whitespace-pre-wrap' : 'line-clamp-4 wrap-anywhere'}>{a.value}</p>
      <div className="flex flex-wrap items-center gap-x-3">
        {cut && <Button variant="link" className={LINK} aria-expanded={open} aria-label={`${word}: ${a.label}`} onClick={() => setOpen(!open)}>{word}</Button>}
        {byWhom(a) && <span className="text-xs text-muted-foreground">{byWhom(a)}</span>}
      </div>
    </div>
  );
}

/** Two columns; in a narrow record each question stands over its answer. */
function Answers({ rows }: { rows: SentAnswer[] }) {
  return (
    <dl className="grid grid-cols-[minmax(0,38fr)_minmax(0,62fr)] text-xs @max-[30em]:grid-cols-[minmax(0,1fr)]">
      {rows.map((a, i) => (
        <Fragment key={i}>
          <dt className="border-t p-1.5 wrap-anywhere text-muted-foreground @max-[30em]:px-0.5 @max-[30em]:pb-0">{a.label}</dt>
          <dd className="border-t p-1.5 wrap-anywhere whitespace-pre-wrap @max-[30em]:border-0 @max-[30em]:px-0.5 @max-[30em]:pt-0">
            {a.value || <span className="text-muted-foreground">Left empty</span>}
            {byWhom(a) && <span className="block text-muted-foreground">{byWhom(a)}</span>}
          </dd>
        </Fragment>
      ))}
    </dl>
  );
}

const Fold = ({ title, children }: { title: string; children: ReactNode }) => (
  <details className="group">
    <summary className="flex min-h-9 cursor-pointer list-none items-center gap-1.5 font-medium compact:min-h-11 [&::-webkit-details-marker]:hidden"><ChevronRightIcon aria-hidden className="size-4 transition-transform group-open:rotate-90" />{title}</summary>
    {children}
  </details>
);

/** "Did it go through?" for a form whose site did not say, above the rest of the Progress tab; then what the answer came to, with its Undo. */
export function SentQuestion({ d }: { d: JobDetail }) {
  const answer = useAnswerSent(d.id), reopen = useReopenSent(d.id);
  const [said, setSaid] = useState<{ id: number; sent: boolean } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const status = useRef<HTMLParagraphElement>(null);
  const ask = d.sentForms?.find((f) => f.state === 'open');
  const busy = answer.isPending || reopen.isPending;
  const at = useRef(0);
  const pressed = useRef('');
  const shown = said && !d.sentForms?.some((f) => f.id === said.id && f.state === 'open') ? said : null;
  // The pressed button is gone: the cursor goes to what came of it, once the job's own answer has drawn it.
  const now = shown ? `said${shown.id}` : ask ? `ask${ask.id}` : '';
  useEffect(() => {
    if (!pressed.current || !now || now === pressed.current) return;
    pressed.current = '';
    status.current?.focus({ preventScroll: true });
  }, [now]);
  const act = (run: () => Promise<unknown>, then: () => void) => {
    // The second press of a double press lands on what replaced the first's button.
    if (busy || performance.now() - at.current < 350) return;
    setFailed(null);
    void run().then(() => { at.current = performance.now(); then(); pressed.current = now; }, (e: Error) => setFailed(e.message));
  };
  if (!ask && !shown) return null;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-2 pb-4">
      {shown && (
        <div className="flex flex-wrap items-center gap-x-2.5">
          <p ref={status} tabIndex={-1} role="status">{shown.sent ? (d.status === 'applied' ? 'Moved to Applied.' : 'Answers saved.') : 'Not marked as applied. Saved answers removed.'}</p>
          <Button variant="link" className={LINK} disabled={busy} onClick={() => act(() => reopen.mutateAsync(shown.id), () => setSaid(null))}>Undo</Button>
        </div>
      )}
      {ask && (
        <section aria-label="Did it go through?" className="grid grid-cols-[minmax(0,1fr)] gap-2 rounded-lg border border-mid bg-mid-soft p-3">
          <p ref={shown ? undefined : status} tabIndex={-1} className="font-semibold">Did it go through?</p>
          <p>You submitted the form on {dateTime(ask.at)}. The site didn&apos;t say if it was sent.</p>
          <div className="flex flex-wrap gap-2">
            <Button className="h-auto min-h-9 max-w-full whitespace-normal compact:min-h-11" disabled={busy} onClick={() => act(() => answer.mutateAsync({ id: ask.id, sent: true }), () => setSaid({ id: ask.id, sent: true }))}>Yes, it was sent</Button>
            <Button variant="outline" className="h-auto min-h-9 compact:min-h-11" disabled={busy} onClick={() => act(() => answer.mutateAsync({ id: ask.id, sent: false }), () => setSaid({ id: ask.id, sent: false }))}>No</Button>
          </div>
        </section>
      )}
      {failed && <p role="alert" className="text-destructive">{failed}</p>}
    </div>
  );
}
