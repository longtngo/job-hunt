import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Trash2Icon } from 'lucide-react';
import { toast } from '@/lib/messages';
import type { SavedAnswer, SavedAnswerInput } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useAddAnswer, useApi, useApplyEnabled, useDeleteAnswer, useOnce, usePatchAnswer, useSavedAnswers } from '@/api/hooks';
import { useDraft, useDrafts, useSave } from '@/lib/drafts';
import { plural } from '@/lib/format';
import { focusLost } from '@/lib/return-focus';
import { useRowGone } from '@/lib/too-soon';
import { cn } from '@/lib/utils';
import { api, ApiError, inputRefused } from '@/api/client';
import { useUnsaved, wrongField } from './leave';
import { Act, BOX, CONTROL, undoOf, useKeepFocus } from './SettingRow';

const NOTE = 'text-sm text-muted-foreground';
/** One draft per form: the answer's id, or `new`. */
const DRAFT = 'settings:answer:';
type FormId = number | 'new';

/** Add or edit one answer. It keeps its own draft and its own save, so a save that lands closes this form and no other. A refusal
 * stays here inline. `onDone`: close it; `box` is the form, for where focus was. */
function AnswerForm({ row, onDone }: { row: SavedAnswer | null; onDone: (box: Element | null) => void }) {
  const key = `${DRAFT}${row?.id ?? 'new'}`;
  const start: SavedAnswerInput = { question: row?.question ?? '', answer: row?.answer ?? '' };
  const { value: v, set, clear, dirty, left } = useDraft(key, start);
  const add = useAddAnswer();
  const patch = usePatchAnswer();
  const error = row ? patch.error : add.error;
  const box = useRef<HTMLDivElement>(null);
  const flow = useSave(key, () => onDone(box.current)); // closes a form left and come back to while its save was out
  const gone = useRef(false); // cancelled: its own late save closes nothing
  const [tried, setTried] = useState(false); // Save was asked for with a field empty
  const id = `answer-${row?.id ?? 'new'}`;
  const errId = `${id}-err`;
  // The API's 400 reads "field: message" and names one field; the duplicate 409 is the question's. Anything else marks neither (the text still describes both).
  const t = { question: v.question.trim(), answer: v.answer.trim() };
  const empty = !t.question ? 'q' : !t.answer ? 'a' : null;
  const message = tried && empty ? (empty === 'q' ? 'Write the question.' : 'Write the answer.') : error?.message;
  const qBad = (tried && empty === 'q') || (error instanceof ApiError && error.status === 409) || (inputRefused(error) && error.message.startsWith('question:'));
  const aBad = (tried && empty === 'a') || (inputRefused(error) && error.message.startsWith('answer:'));
  const save = () => {
    if (empty) { setTried(true); return wrongField(() => document.getElementById(`${id}-${empty}`)); }
    return new Promise<boolean>((done) => {
      if (flow.busy) return done(false);
      // The pressing form closes itself too: an answer that comes before the next draw never shows as busy.
      flow.save(() => (row ? patch.mutateAsync({ id: row.id, ...t }) : add.mutateAsync(t)), () => { if (!gone.current) { clear(); onDone(box.current); } done(true); }, () => done(false));
    });
  };
  const cancel = () => { gone.current = true; flow.drop(); clear(); onDone(box.current); };
  useUnsaved(dirty, { name: 'Saved answer', busy: flow.busy, save, discard: cancel });
  return (
    <div ref={box} className="grid gap-2 py-2.5">
      <div className="grid gap-1 text-sm font-medium"><label htmlFor={`${id}-q`}>Question</label><Input autoFocus={!left} id={`${id}-q`} readOnly={flow.busy} className={cn('font-normal', CONTROL, BOX)} aria-invalid={qBad || undefined} aria-describedby={message ? errId : undefined} value={v.question} onChange={(e) => set('question', e.target.value)} /></div>
      <div className="grid gap-1 text-sm font-medium"><label htmlFor={`${id}-a`}>Answer</label><Textarea id={`${id}-a`} rows={2} readOnly={flow.busy} className={cn('font-normal', BOX)} aria-invalid={aBad || undefined} aria-describedby={message ? errId : undefined} value={v.answer} onChange={(e) => set('answer', e.target.value)} /></div>
      <div className="flex flex-wrap items-center gap-2">
        <Act busy={flow.busy || !!empty} onClick={() => void save()}>Save answer</Act>
        <Act variant="ghost" onClick={cancel}>Cancel</Act>
        {message && <span id={errId} role="alert" className="text-sm text-destructive">{message}</span>}
      </div>
    </div>
  );
}

/** Application answers, Saved answers: question, answer, how often it was used and where last; Edit, Delete (with Undo), Add an answer. */
export function SavedAnswers() {
  const list = useSavedAnswers();
  const rowGone = useRowGone(list.data?.map((a) => a.id) ?? []);
  const applyOn = useApplyEnabled(); // off: no agent or filling is named
  const del = useDeleteAnswer();
  const restore = useApi((id: number) => api('POST', `apply/answers/${id}/restore`), ['apply'], { silent: true });
  const { once, pending } = useOnce();
  const drafts = useDrafts<unknown>();
  // The forms that are open; one with typed text left from before opens again.
  const [forms, setForms] = useState(() => new Set<FormId>([...drafts.keys()].filter((k) => k.startsWith(DRAFT)).map((k) => { const at = k.slice(DRAFT.length); return at === 'new' ? 'new' : Number(at); })));
  const [shown, setShown] = useState<Set<number>>(new Set()); // secret answers you chose to see
  const keep = useKeepFocus();
  const addButton = useRef<HTMLButtonElement>(null);
  const flip = (set: typeof setShown, id: number) => set((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n; });
  const open = (id: FormId) => setForms((s) => new Set(s).add(id));
  /** Closes one form and puts focus on what opened it, unless the person is busy somewhere else. */
  const close = (id: FormId, box: Element | null) => {
    const mine = focusLost(null) || !!box?.contains(document.activeElement);
    flushSync(() => setForms((s) => { const n = new Set(s); n.delete(id); return n; }));
    if (mine) (id === 'new' ? addButton.current : document.querySelector<HTMLElement>(`[data-answer="${id}"] [data-edit]`))?.focus({ preventScroll: true });
  };
  const remove = (a: SavedAnswer) => once(`delete-${a.id}`, async () => {
    await del.mutateAsync(a.id);
    // The row is back under its id (drawn a moment after the answer lands); the section's heading only when that was refused.
    let refused = false;
    // A saved answer lets the app fill and send by itself: its Undo stands only until the next decision.
    toast(`Deleted: ${a.question}`, { id: `answer-${a.id}`, undo: { alone: true, ...undoOf(`Brought back: ${a.question}`, `Couldn't bring back: ${/[.?!]$/.test(a.question) ? a.question : `${a.question}.`}`,
      () => { refused = false; return restore.mutateAsync(a.id).catch((e: unknown) => { refused = true; throw e; }); },
      () => document.querySelector<HTMLElement>(`[data-answer="${a.id}"]`) ?? (refused ? document.querySelector<HTMLElement>('#saved-answers h2') : null)) } });
  });
  if (list.isError && !list.data) return <p className="text-sm">Could not load your saved answers.</p>;
  if (!list.data) return <p className={NOTE}>Loading…</p>;
  const row = (a: SavedAnswer) => forms.has(a.id) ? (
    <li key={a.id} data-row data-answer={a.id} className="border-b"><AnswerForm row={a} onDone={(box) => close(a.id, box)} /></li>
  ) : (
    <li key={a.id} data-row data-answer={a.id} tabIndex={-1} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b py-2.5 text-sm">
      <div className="min-w-0 flex-1 basis-48 wrap-anywhere">
        <b>{a.question}</b>
        <div className="whitespace-pre-wrap text-muted-foreground">
          {a.secret && !shown.has(a.id) ? '(hidden)' : a.answer}
          {a.secret && <Button variant="link" className="ml-2 h-auto min-h-9 min-w-9 p-0 max-[839px]:min-h-11 max-[839px]:min-w-11 [@media(height<480px)]:min-h-11 [@media(height<480px)]:min-w-11" aria-label={`${shown.has(a.id) ? 'Hide' : 'Show'} answer to ${a.question}`} onClick={() => flip(setShown, a.id)}>{shown.has(a.id) ? 'Hide' : 'Show'}</Button>}
        </div>
        <div className={NOTE}>Used {plural(a.uses, 'time')}{a.lastUsedOn && ` · last ${a.lastUsedOn}`}</div>
        {a.secret && <div className={NOTE}>{applyOn ? 'Looks secret: it fills only a question worded the same way, is never sent to the AI, and shows as (hidden) in records.' : 'Looks secret: it is never sent to the AI, and shows as (hidden) in records.'}</div>}
      </div>
      <div className="ml-auto flex gap-1">
        <Act data-edit variant="ghost" aria-label={`Edit ${a.question}`} title={`Edit ${a.question}`} onClick={() => open(a.id)}>Edit</Act>
        <Act variant="ghost" size="icon" className="size-9 max-[839px]:size-11" aria-label={`Delete ${a.question}`} title={`Delete ${a.question}`} busy={pending(`delete-${a.id}`)} onClick={(e) => { if (!rowGone(e)) void remove(a); }}><Trash2Icon aria-hidden /></Act>
      </div>
    </li>
  );
  return (
    <div ref={keep.ref}>
      {list.data.length ? <ul>{list.data.map(row)}</ul> : <p className="text-sm">{applyOn ? 'No saved answers yet. When the agent asks you something on a form, tick Remember for next time.' : 'No saved answers yet.'}</p>}
      {forms.has('new')
        ? <AnswerForm row={null} onDone={(box) => close('new', box)} />
        : <Button ref={addButton} variant="outline" className={cn('mt-3', CONTROL)} onClick={() => open('new')}>Add an answer</Button>}
    </div>
  );
}
