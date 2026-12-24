import { useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Trash2Icon } from 'lucide-react';
import { toast } from 'sonner';
import type { SavedAnswer, SavedAnswerInput } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { UNDO_MS, useAddAnswer, useApplyEnabled, useDeleteAnswer, useOnce, usePatchAnswer, useSavedAnswers } from '@/api/hooks';
import { plural } from '@/lib/format';
import { focusAfterUndo } from '@/lib/return-focus';
import { cn } from '@/lib/utils';
import { ApiError, inputRefused } from '@/api/client';
import { useUnsaved } from './leave';
import { Act, BOX, CONTROL, useKeepFocus } from './SettingRow';

const NOTE = 'text-sm text-muted-foreground';
/** The row's button with this name, once it is drawn. */
const named = (label: string) => [...document.querySelectorAll<HTMLElement>('button[aria-label]')].find((b) => b.getAttribute('aria-label') === label) ?? null;

/** Add or edit one answer. `onSave` rejects on a refusal, which stays here inline; the form closes only after a save. */
function AnswerForm({ start, busy, error, onSave, onCancel }: { start: SavedAnswerInput; busy: boolean; error: Error | null; onSave: (v: SavedAnswerInput) => Promise<unknown>; onCancel: () => void }) {
  const [v, setV] = useState({ question: start.question, answer: start.answer });
  const out = useRef(false); // two presses before the next draw send once
  const id = useId();
  const errId = `${id}-err`;
  // The API's 400 reads "field: message" and names one field; the duplicate 409 is the question's. Anything else marks neither (the text still describes both).
  const message = error?.message;
  const qBad = (error instanceof ApiError && error.status === 409) || (inputRefused(error) && error.message.startsWith('question:'));
  const aBad = inputRefused(error) && error.message.startsWith('answer:');
  const t = { question: v.question.trim(), answer: v.answer.trim() };
  const full = !!t.question && !!t.answer;
  const save = async () => {
    if (out.current || !full) return false;
    out.current = true;
    try { await onSave(t); return true; } catch { return false; } finally { out.current = false; }
  };
  useUnsaved(v.question !== start.question || v.answer !== start.answer, { name: 'Saved answer', busy, save, discard: onCancel });
  return (
    <div className="grid gap-2 py-2.5">
      <div className="grid gap-1 text-sm font-medium"><label htmlFor={`${id}-q`}>Question</label><Input autoFocus id={`${id}-q`} readOnly={busy} className={cn('font-normal', CONTROL, BOX)} aria-invalid={qBad || undefined} aria-describedby={message ? errId : undefined} value={v.question} onChange={(e) => setV({ ...v, question: e.target.value })} /></div>
      <div className="grid gap-1 text-sm font-medium"><label htmlFor={`${id}-a`}>Answer</label><Textarea id={`${id}-a`} rows={2} readOnly={busy} className={cn('font-normal', BOX)} aria-invalid={aBad || undefined} aria-describedby={message ? errId : undefined} value={v.answer} onChange={(e) => setV({ ...v, answer: e.target.value })} /></div>
      <div className="flex flex-wrap items-center gap-2">
        <Act busy={busy || !full} onClick={() => void save()}>Save answer</Act>
        <Act variant="ghost" onClick={onCancel}>Cancel</Act>
        {message && <span id={errId} role="alert" className="text-sm text-destructive">{message}</span>}
      </div>
    </div>
  );
}

/** Application answers, Saved answers: question, answer, how often it was used and where last; Edit, Delete (with Undo), Add an answer. */
export function SavedAnswers() {
  const list = useSavedAnswers();
  const applyOn = useApplyEnabled(); // off: no agent or filling is named
  const add = useAddAnswer();
  const back = useAddAnswer(); // Undo's own: its refusal is not the add form's
  const patch = usePatchAnswer();
  const del = useDeleteAnswer();
  const { once, pending } = useOnce();
  const [editing, setEditing] = useState<number | 'new' | null>(null);
  const [shown, setShown] = useState<Set<number>>(new Set()); // secret answers you chose to see
  const keep = useKeepFocus();
  const addButton = useRef<HTMLButtonElement>(null);
  const toggle = (id: number) => setShown((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n; });
  const open = (e: number | 'new' | null) => { add.reset(); patch.reset(); setEditing(e); };
  /** Closes the form and puts focus on what opened it, if focus was in the form. */
  const close = (to: () => HTMLElement | null, write: () => void) => {
    const inside = keep.box.current?.contains(document.activeElement);
    flushSync(write);
    if (inside) to()?.focus();
  };
  const remove = (a: SavedAnswer) => once(`delete-${a.id}`, async () => {
    await del.mutateAsync(a.id);
    toast(`Deleted: ${a.question}`, { id: `answer-${a.id}`, duration: UNDO_MS, action: { label: 'Undo', onClick: () => {
      // The answer is added again: how often it was used starts over.
      const done = back.mutateAsync({ question: a.question, answer: a.answer }).then(
        () => { toast(`Brought back: ${a.question}`); },
        (e: unknown) => { toast.error(`Couldn't bring back: ${a.question}.`); throw e; },
      );
      focusAfterUndo(() => named(`Edit ${a.question}`), done);
      done.catch(() => undefined);
    } } });
  });
  if (list.isError && !list.data) return <p className="text-sm">Could not load your saved answers.</p>;
  if (!list.data) return <p className={NOTE}>Loading…</p>;
  const row = (a: SavedAnswer) => editing === a.id ? (
    <li key={a.id} className="border-b">
      <AnswerForm start={a} busy={patch.isPending} error={patch.error} onCancel={() => close(() => named(`Edit ${a.question}`), () => open(null))}
        onSave={async (b) => { await patch.mutateAsync({ id: a.id, ...b }); close(() => named(`Edit ${b.question}`), () => setEditing(null)); }} />
    </li>
  ) : (
    <li key={a.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b py-2.5 text-sm">
      <div className="min-w-0 flex-1 basis-48 wrap-anywhere">
        <b>{a.question}</b>
        <div className="whitespace-pre-wrap text-muted-foreground">
          {a.secret && !shown.has(a.id) ? '(hidden)' : a.answer}
          {a.secret && <Button variant="link" className="ml-2 h-auto min-h-9 p-0 max-[839px]:min-h-11" aria-label={`${shown.has(a.id) ? 'Hide' : 'Show'} answer to ${a.question}`} onClick={() => toggle(a.id)}>{shown.has(a.id) ? 'Hide' : 'Show'}</Button>}
        </div>
        <div className={NOTE}>Used {plural(a.uses, 'time')}{a.lastUsedOn && ` · last ${a.lastUsedOn}`}</div>
        {a.secret && <div className={NOTE}>{applyOn ? 'Looks secret: it fills only a question worded the same way, is never sent to the AI, and shows as (hidden) in records.' : 'Looks secret: it is never sent to the AI, and shows as (hidden) in records.'}</div>}
      </div>
      <div className="ml-auto flex gap-1">
        <Act variant="ghost" aria-label={`Edit ${a.question}`} title={`Edit ${a.question}`} onClick={() => open(a.id)}>Edit</Act>
        <Act variant="ghost" size="icon" className="size-9 max-[839px]:size-11" aria-label={`Delete ${a.question}`} title={`Delete ${a.question}`} busy={pending(`delete-${a.id}`)} onClick={() => remove(a)}><Trash2Icon aria-hidden /></Act>
      </div>
    </li>
  );
  return (
    <div ref={keep.ref}>
      {list.data.length ? <ul>{list.data.map(row)}</ul> : <p className="text-sm">{applyOn ? 'No saved answers yet. When the agent asks you something on a form, tick Remember for next time.' : 'No saved answers yet.'}</p>}
      {editing === 'new' ? (
        <AnswerForm start={{ question: '', answer: '' }} busy={add.isPending} error={add.error} onCancel={() => close(() => addButton.current, () => open(null))}
          onSave={async (b) => { await add.mutateAsync(b); close(() => addButton.current, () => setEditing(null)); }} />
      ) : <Button ref={addButton} variant="outline" className={cn('mt-3', CONTROL)} onClick={() => open('new')}>Add an answer</Button>}
    </div>
  );
}
