import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Check, ChevronLeftIcon, Download, XIcon } from 'lucide-react';
import { WORDING_REFUSED, lineOf, openAsk, plural, type Answer, type WordingChange, type WordingPut, type WordingView } from '@jh/shared';
import { ApiError } from '@/api/client';
import { downloadWording, useApproveWording, usePutWording, useWording } from '@/api/hooks';
import { Button } from '@/components/ui/button';
import { Sheet, SheetClose, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { toast, unsay } from '@/lib/messages';
import { HANDLE, useSplit } from '@/lib/resize';
import { justBefore, justOpened } from '@/lib/too-soon';
import { useCompact } from '@/lib/use-compact';
import { cn } from '@/lib/utils';
import { DraftDocument, isChecked } from './DraftDocument';
import { alertLine, message } from './GeneralResume';
import { TermBox } from './TermBox';
import { focusTitle, WordingCard } from './WordingCard';
import { LINE, TERM, useWordingDrafts } from './wording-drafts';
import { goneText } from './WordingRow';

type PutChange = WordingPut['changes'][number];
type Patch = { id?: string; set?: (c: WordingChange) => Partial<PutChange>; term?: string; answer?: Answer };

/** The whole state as it stands, with one change or one answer set. One that is gone is a refusal: a PUT without it would seem saved. */
function toPut({ updatedAt, draft }: WordingView, { id, set, term, answer }: Patch): WordingPut {
  if (!draft || (id !== undefined && !draft.changes.some((c) => c.id === id)) || (term !== undefined && !draft.missing.some((m) => m.term === term))) throw new ApiError(409, 'It changed. Look again.');
  return {
    updatedAt: updatedAt!,
    changes: draft.changes.map((c) => ({ id: c.id, text: c.text, status: c.status, ok: !!c.ask?.ok, checked: c.checked, ...(c.id === id && set!(c)) })),
    missing: draft.missing.map((m) => ({ term: m.term, answer: m.term === term ? answer! : m.answer })),
  };
}

const conflict = (e: unknown) => e instanceof ApiError && e.status === 409;
const notSaved = (e: Error) => `Not saved: ${e.message.replace(/\.$/, '')}.`;
const KEPT = `${WORDING_REFUSED.otherWindow} Your text is kept.`;
/** Why typed words were not saved: only the other window's 409 is said as that, any other 409 in the server's words. */
const refusal = (e: Error) => !conflict(e) ? notSaved(e) : e.message === WORDING_REFUSED.otherWindow ? KEPT : e.message;
const UNSAVED = 'Save or cancel your edit first.';
// Large text on a phone: a window under 18 of the person's own ems (a container query's rem is theirs). Paddings and the two header
// buttons stop growing there, so words get the room. At the usual 16px text no phone is that narrow.
const HEAD_KEY = '@max-[18rem]:size-[44px]!';
const VIEW = 'h-11 flex-1 @max-[18rem]:px-[4px] text-muted-foreground';
/** One list, so that the drafts see it change only when the server's does. */
const NONE: WordingChange[] = [];
/** The full-window review of the general resume's wording draft (backlog 247). */
export function WordingReview({ onClose, onApproved }: { onClose: () => void; onApproved: () => void }) {
  const compact = useCompact();
  const wording = useWording(true);
  const approve = useApproveWording();
  const put = usePutWording();
  const download = useMutation({ mutationFn: downloadWording });
  const split = useSplit('wording');
  const title = useRef<HTMLHeadingElement>(null);
  const doc = useRef<HTMLDivElement>(null);
  const sending = useRef(false);
  const [seg, setSeg] = useState<'notes' | 'resume'>('notes');
  const [picked, setPicked] = useState<string | null>(null);
  // The line pointed at (`asked`: by a refused press); a new object each time, so each one scrolls.
  const [point, setPoint] = useState<{ id: string; asked?: boolean; focus?: boolean } | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [form, setForm] = useState<string | null>(null);
  // What takes the focus once it is drawn.
  const [focusAt, setFocusAt] = useState<{ at: string } | null>(null);
  const list = useRef<HTMLHeadingElement>(null);
  // The terms whose + is being sent. Not kept with the draft: a window opened again cannot hear how it ends.
  const [out, setOut] = useState<string[]>([]);
  const leaving = useRef(false);
  // Each card and badge holds its own buttons for a moment after its own redraw: a second tap on it presses nothing.
  const redraws = useRef(new Map<string, number>());
  const redrawn = (key: string) => redraws.current.set(key, Date.now());
  const early = (key: string, e: MouseEvent) => e.detail >= 2 || justBefore(e, redraws.current.get(key) ?? -Infinity);
  useEffect(() => { title.current?.focus(); }, []);
  useEffect(() => {
    if (!point) return;
    const line = doc.current?.querySelector<HTMLElement>(`[data-change="${point.id}"]`);
    line?.scrollIntoView({ block: 'center' });
    if (point.focus) line?.focus({ preventScroll: true });
  }, [point]);
  useEffect(() => { if (focusAt) document.querySelector<HTMLElement>(focusAt.at)?.focus(); }, [focusAt]);
  const focusEditor = (id: string) => setFocusAt({ at: `[data-editor="${id}"]` });

  // What was on screen stays while an Approve is out and until the window goes: the answer to it has no document.
  const last = useRef(wording.data);
  if (wording.data?.doc) last.current = wording.data;
  // Nothing under the header takes a press or a key while it is being approved: it would be left out, unsaid.
  const approving = approve.isPending || approve.isSuccess;
  const view = approving ? last.current : wording.data;
  const draft = view?.draft;
  const shown = draft && view.doc ? { view, draft, doc: view.doc } : null;
  const drafts = useWordingDrafts(draft?.changes ?? NONE);
  const changes = draft?.changes.filter((c) => c.status === 'new') ?? [];
  const n = changes.filter(isChecked).length;
  const asking = point?.asked ? draft?.changes.find((c) => c.id === point.id) : undefined;
  const why = !shown ? null
    : view!.state === 'finding' ? 'New suggestions are being found. Approve waits for them.'
      : !draft!.changes.length ? 'There is nothing left to approve.'
        : null;

  /** False, with the question pointed at, while one waits for its answer. */
  const answered = () => {
    const open = shown!.draft.changes.find(openAsk);
    if (!open) return true;
    setPoint({ id: open.id, asked: true });
    setSeg('resume');
    return false;
  };
  const send = (patch: Patch) => put.mutateAsync((v) => toPut(v, patch));
  const refusedPut = (e: Error) => {
    if (conflict(e)) void wording.refetch();
    setSaid(conflict(e) ? e.message : notSaved(e));
  };

  /** Saves a line's editor, if it holds anything new, and closes it. False: refused, and the editor stays with its words. */
  const save = (c: WordingChange): Promise<boolean> => {
    const key = LINE + c.id;
    const typed = drafts.words().find((w) => w.key === key)?.text;
    if (typed === undefined) {
      drafts.drop(key);
      return Promise.resolve(true);
    }
    const text = typed.trim();
    return send({ id: c.id, set: () => ({ text, status: 'new', typed: true }) }).then(
      () => {
        // Typed on while it was out: the editor stays with the newer words, also those typed back to the line as it was.
        const now = drafts.get(key);
        if (now?.text === typed) drafts.drop(key);
        else if (now) drafts.keep(key, { ...now, typed: true }, true);
        // Buttons come where Save was: a second tap must not press one.
        redrawn(`c:${c.id}`);
        return true;
      },
      (e: Error) => {
        if (conflict(e)) void wording.refetch();
        drafts.fail(key, refusal(e));
        return false;
      },
    );
  };
  /** Saves every editor, one already refused aside: it waits for its own Try again. */
  const saveAll = (but?: string) => Promise.all((draft?.changes ?? []).filter((c) => c.id !== but && drafts.get(LINE + c.id) && !drafts.error(LINE + c.id)).map(save));
  const edit = (id: string) => {
    const c = draft?.changes.find((x) => x.id === id);
    if (!c || approving) return;
    void saveAll(id);
    if (!drafts.get(LINE + id)) drafts.keep(LINE + id, { text: lineOf(c) }, false);
    setSeg('notes');
    focusEditor(id);
  };
  // Back waits for a save only when there is one to wait for.
  const back = () => {
    if (!drafts.words().some((w) => w.change && !drafts.error(w.key))) return onClose();
    if (leaving.current) return;
    leaving.current = true;
    void saveAll().then((ok) => {
      leaving.current = false;
      if (ok.every(Boolean)) onClose();
      else setSeg('notes');
    });
  };
  // The browser's own Back takes the window without asking it.
  const flush = useRef<() => unknown>(() => undefined);
  flush.current = saveAll;
  useEffect(() => () => { void flush.current(); unsay('wording-line'); unsay('wording-added'); }, []);

  /** A button's answer. A second press of a double press, and one just after its own redraw, does nothing. */
  const press = (key: string, patch: Patch, e: MouseEvent | undefined, done?: (v: WordingView) => void, failed: (e: Error) => void = refusedPut) => {
    if (e && early(key, e)) return;
    setSaid(null);
    void send(patch).then((v) => { redrawn(key); done?.(v); }, failed);
  };
  const change = (c: WordingChange, e: MouseEvent, set: Partial<PutChange>, done?: (v: WordingView) => void) => {
    focusTitle(`c:${c.id}`);
    press(`c:${c.id}`, { id: c.id, set: () => set }, e, done);
  };
  const newVersion = (c: WordingChange, e: MouseEvent) => {
    // What it printed as their words, so Undo puts the same line back.
    const theirs = c.lineId !== null && c.text !== c.ai ? { text: lineOf({ ...c, status: 'new' }), status: c.status } : null;
    change(c, e, c.lineId === null ? { status: 'new' } : { text: c.ai, status: 'new' }, theirs ? (v) => {
      const left = lineOf(v.draft!.changes.find((x) => x.id === c.id)!);
      toast('Your words were replaced.', {
        undo: { said: theirs.status === 'old' ? 'The old words are back.' : 'Your words are back.', failed: "Couldn't bring your words back.", run: () => send({
          id: c.id,
          set: (now) => {
            // Anything done to the line since is newer than what Undo would put back.
            if (lineOf(now) !== left) throw new ApiError(409, 'That line changed since.');
            return theirs;
          },
        }) },
      });
    } : undefined);
  };
  /** The draft as it is now, for a message's button pressed later. */
  const latest = useRef({ edit, draft });
  latest.current = { edit, draft };

  const answer = (term: string, a: Answer, e?: MouseEvent) => {
    const key = `t:${term}`;
    if (e && early(key, e)) return;
    const m = draft?.missing.find((x) => x.term === term);
    const home = m?.home ?? null;
    const line = draft?.changes.find((c) => c.lineId !== null && c.lineId === home);
    const adding = a?.used === true;
    const was = a === null && m?.answer?.used ? m.answer : null;
    focusTitle(key);
    // A restored note that is sent is the person's again: refused, it stops Approve like any other.
    const mine = drafts.get(TERM + term);
    if (adding && mine?.restored) drafts.keep(TERM + term, { job: mine.job, note: mine.note }, true);
    const go = () => press(key, { term, answer: a }, undefined, () => {
      setOut((all) => all.filter((t) => t !== term));
      if (was) {
        // Undo of + puts the note back in the + form, as it last read.
        const note = draft?.changes.find((c) => c.lineId === null && c.terms.includes(term))?.text ?? was.note;
        if (note && !drafts.get(TERM + term)?.note) drafts.keep(TERM + term, { job: was.job, note, restored: true }, false);
      }
      if (!adding) return;
      // A form typed in since (the window left and opened again) is not the one sent: it stays.
      const now = drafts.get(TERM + term);
      if (now?.job === a.job && (now.note ?? '') === a.note) {
        drafts.drop(TERM + term);
        setForm((open) => (open === term ? null : open));
      }
      const label = view?.lists.find((l) => l.id === home)?.label ?? view?.jobs.find((j) => j.id === a.job)?.employer;
      toast(`${term} added under ${label}.`, {
        id: 'wording-added',
        action: {
          label: 'Show it',
          onClick: () => {
            const all = latest.current.draft?.changes.filter((c) => c.terms.includes(term)) ?? [];
            const c = all.find((x) => x.lineId !== null) ?? all[0];
            if (!c) return;
            setSeg('resume');
            setPoint({ id: c.id, focus: true });
          },
        },
      });
    }, (err) => {
      if (adding) {
        setOut((all) => all.filter((t) => t !== term));
        if (conflict(err)) void wording.refetch();
        drafts.fail(TERM + term, refusal(err));
      } else if (conflict(err) && err.message.startsWith(WORDING_REFUSED.yourWords)) {
        toast(err.message, { id: 'wording-line', action: line && { label: 'Edit line', onClick: () => latest.current.edit(line.id) } });
      } else refusedPut(err);
    });
    if (adding) setOut((all) => [...all, term]);
    // Typed words on the line go first, as they would by any other way out of the editor.
    if ((adding || was) && line && drafts.words().some((w) => w.key === LINE + line.id)) void save(line).then((ok) => { if (ok) go(); else if (adding) setOut((all) => all.filter((t) => t !== term)); });
    else go();
  };

  const card = (c: WordingChange, editable?: boolean) => {
    const mine = editable ? drafts.get(LINE + c.id) : undefined;
    // Words typed now would be saved without the term being put on this line.
    const adding = out.some((t) => draft?.missing.find((m) => m.term === t)?.home === c.lineId && c.lineId !== null);
    return (
      <WordingCard change={c}
        editing={mine && { text: mine.text!, unchanged: !drafts.words().some((w) => w.key === LINE + c.id), readOnly: adding, error: drafts.error(LINE + c.id) }}
        onOld={(e) => change(c, e, { status: 'old' })}
        onNew={(e) => newVersion(c, e)}
        onRight={(e) => change(c, e, { ok: true })}
        onCheck={() => check(c)}
        onEdit={() => { setPicked(null); edit(c.id); }}
        onType={(text) => {
          // Typed means other than the line: typed back, the editor follows its line again.
          const typed = text.trim() !== lineOf(c);
          drafts.type(LINE + c.id, { text, typed }, typed);
        }}
        onSave={() => { focusTitle(`c:${c.id}`); void save(c).then((ok) => { if (!ok) focusEditor(c.id); }); }}
        onCancel={() => { drafts.drop(LINE + c.id); redrawn(`c:${c.id}`); focusTitle(`c:${c.id}`); }} />
    );
  };
  const words = drafts.words();
  const gone = words.filter((w) => w.id !== undefined && !w.change);
  // Its line goes with the words it was about: a later edit does not bring it back.
  useEffect(() => { if (!words.length) setSaid((now) => (now === UNSAVED ? null : now)); }, [words.length]);

  const approvePress = () => {
    if (sending.current || !answered()) return;
    // Words typed and not sent would be left out: to them, wherever they are.
    const first = words[0];
    if (first) {
      setSaid(UNSAVED);
      setSeg('notes');
      if (first.term !== undefined) {
        setForm(first.term);
        setFocusAt({ at: '[data-form-note]' });
      } else if (first.change) focusEditor(first.id);
      else setFocusAt({ at: `[data-gone="${first.id}"]` });
      return;
    }
    const { updatedAt, hash } = shown!.view;
    if (updatedAt === null || hash === null) return;
    sending.current = true;
    approve.mutateAsync({ updatedAt, hash }).then(onApproved, (e: unknown) => {
      if (conflict(e)) void wording.refetch();
    }).finally(() => { sending.current = false; });
  };
  const approveButton = (className?: string) => (
    <Button className={cn('compact:h-auto compact:min-h-11', className)} disabled={!shown || !!why || approve.isPending || put.isPending} aria-describedby={why ? 'wording-why' : undefined} onClick={approvePress}>
      {approve.isPending ? 'Approving…' : <><Check aria-hidden />Approve</>}
    </Button>
  );
  const check = (c: WordingChange) => {
    setSaid(null);
    void send({ id: c.id, set: (now) => ({ checked: isChecked(now) ? null : lineOf(now) }) }).catch(refusedPut);
  };
  const sheet = draft?.changes.find((c) => c.id === picked);

  return (
    <section aria-label="Wording for your resume" className="@container flex h-full min-h-0 flex-col bg-card [@media(height<480px)]:overflow-auto">
      <div className="flex flex-none items-center gap-2 border-b px-2 py-2 @max-[18rem]:gap-[4px] @max-[18rem]:px-[4px]">
        <Button variant="ghost" size="icon" className={cn('compact:size-11', HEAD_KEY)} aria-label="Back to Resumes" title="Back to Resumes" onClick={back}><ChevronLeftIcon aria-hidden /></Button>
        <div className="min-w-0 flex-1 wrap-anywhere">
          <h2 ref={title} tabIndex={-1} data-focus-home className="text-base font-semibold outline-none">Wording for your resume</h2>
          {shown ? <p className="text-sm text-muted-foreground @max-[18rem]:hidden">From skills {plural(shown.draft.jobs, 'job')} {shown.draft.jobs === 1 ? 'asks' : 'ask'} for</p>
            : wording.isPending && <Skeleton className="mt-1 h-4 w-40 @max-[18rem]:hidden" />}
        </div>
        <Button variant="outline" size={compact ? 'icon' : 'default'} className={cn('compact:size-11', HEAD_KEY)} aria-label="Download" title="Download" disabled={!shown || download.isPending} onClick={() => { if (answered()) download.mutate(); }}>
          <Download aria-hidden />{!compact && 'Download'}
        </Button>
        {!compact && approveButton()}
      </div>
      {compact && (
        <div role="group" aria-label="View" inert={approving} className="mx-3 my-2 flex flex-none flex-wrap gap-0.5 @max-[18rem]:mx-[8px] rounded-lg bg-muted p-0.5">
          {([['Side note', 'notes'], ['Resume', 'resume']] as const).map(([label, v]) => (
            <Button key={v} variant="ghost" aria-pressed={seg === v} className={cn(VIEW, 'aria-pressed:bg-card aria-pressed:font-semibold aria-pressed:text-foreground aria-pressed:ring-2 aria-pressed:ring-primary')} onClick={() => {
              // A refused save is said on the notes: back to them.
              void saveAll().then((ok) => { if (!ok.every(Boolean)) setSeg('notes'); });
              setSeg(v);
            }}>{label}</Button>
          ))}
        </div>
      )}
      {asking && openAsk(asking) && alertLine(`Answer the question about ${openAsk(asking)![0]} first.`)}
      {approve.error && alertLine(approve.error.message)}
      {said && alertLine(said)}
      {why && <p id="wording-why" className="flex-none border-b px-4 py-2 text-sm text-muted-foreground">{why}</p>}

      {!shown && !wording.isPending ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-auto">
          {wording.isError && !wording.data
            ? message('Could not load your suggestions.', { label: 'Try again', press: () => { void wording.refetch(); } })
            : draft && (view!.state === 'ready' || view!.state === 'finding')
              ? message('Your resume cannot be shown now.', { label: 'Back', press: onClose })
              : message('There are no suggestions to review.')}
        </div>
      ) : (
        <div ref={split.row} inert={approving} className="flex min-h-0 flex-1 [@media(height<480px)]:flex-none">
          {(!compact || seg === 'resume') && (
            <div ref={doc} className="min-w-0 flex-1 overflow-auto bg-muted p-2 min-[840px]:p-4">
              {shown ? <DraftDocument contact={shown.view.contact} doc={shown.doc} draft={shown.draft} ids={shown.view.ids} onPick={(id) => { if (!approving) setPicked(id); }} onCheck={check} card={card} /> : <Skeleton className="h-full min-h-60 w-full" />}
            </div>
          )}
          {!compact && <div {...split.handle} className={HANDLE} />}
          {(!compact || seg === 'notes') && (
            <aside aria-label="Notes" className={cn('min-w-0 overflow-auto p-3 text-sm @max-[18rem]:p-[8px]', compact ? 'flex-1' : 'border-l')} style={compact ? undefined : { width: split.width, flexShrink: 0 }}>
              {!shown ? <div className="grid gap-3"><Skeleton className="h-24 w-full" /><Skeleton className="h-40 w-full" /></div> : (
                <>
                  {shown.draft.removed > 0 && <p role="status" className="mb-3 rounded-lg border bg-muted px-3 py-2">{goneText(shown.draft.removed)}</p>}
                  <TermBox missing={shown.draft.missing} changes={shown.draft.changes} jobs={shown.view.jobs}
                    form={form === null ? null : {
                      // Open for a term with no answer, and for as long as something typed is kept.
                      term: form, job: drafts.get(TERM + form)?.job ?? '', note: drafts.get(TERM + form)?.note ?? '',
                      kept: !!drafts.get(TERM + form), out: out.includes(form), error: drafts.error(TERM + form),
                    }}
                    onPlus={(term, e) => {
                      if (early(`t:${term}`, e)) return;
                      redrawn(`t:${term}`);
                      setForm(form === term ? null : term);
                      if (form !== term) setFocusAt({ at: '[data-form-job]' });
                    }}
                    onClose={() => { drafts.drop(TERM + form!); setForm(null); focusTitle(`t:${form}`); }}
                    onType={(v) => drafts.type(TERM + form!, v, !!v.note.trim())}
                    onAnswer={answer} />
                  <h3 ref={list} tabIndex={-1} className="text-base font-semibold outline-none">{shown.draft.changes.length ? plural(changes.length, 'change') : 'No suggestions left'}{n > 0 && `, ${n} of ${changes.length} checked`}</h3>
                  {changes.length > 0 && <p className="mb-2 text-xs text-muted-foreground">Check marks are optional. They help you keep track.</p>}
                  <ul aria-label="Changes" className="grid gap-2.5">
                    {shown.draft.changes.map((c) => <li key={c.id} data-card={c.id} className="rounded-xl border px-3 py-2.5 @max-[18rem]:px-[8px]">{card(c, true)}</li>)}
                  </ul>
                  {gone.map(({ key, id, text }) => (
                    <div key={key} data-gone={id} tabIndex={-1} className="mt-2.5 grid justify-items-start gap-2 rounded-xl border px-3 py-2.5 wrap-anywhere">
                      <p role="alert">This line is gone. Your text:</p>
                      <p className="whitespace-pre-wrap">{text}</p>
                      <Button variant="outline" className="compact:h-11" onClick={() => { drafts.drop(key); list.current?.focus(); }}>Discard</Button>
                    </div>
                  ))}
                </>
              )}
            </aside>
          )}
        </div>
      )}
      {compact && (
        <div className="flex flex-none flex-wrap items-center gap-3 border-t bg-card px-3 py-2 [@media(height<480px)]:sticky [@media(height<480px)]:bottom-0">
          {shown && <span className="text-xs whitespace-nowrap text-muted-foreground">{n} of {changes.length} checked</span>}
          {approveButton('flex-1')}
        </div>
      )}
      <Sheet open={compact && !!sheet} onOpenChange={(o) => { if (!o) setPicked(null); }}>
        {/* The tap that opened it, or the second of a double tap, presses nothing in it. */}
        <SheetContent ref={justOpened} side="bottom" showCloseButton={false} aria-describedby={undefined} className="max-h-[75dvh] gap-0 overflow-auto">
          <SheetHeader className="flex-row items-center justify-between">
            <SheetTitle>About this line</SheetTitle>
            <SheetClose asChild><Button variant="ghost" size="icon" className="size-11" aria-label="Close"><XIcon aria-hidden /></Button></SheetClose>
          </SheetHeader>
          <div className="px-4 pb-4">{sheet && card(sheet)}</div>
        </SheetContent>
      </Sheet>
    </section>
  );
}
