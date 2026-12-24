import { useId, useRef, useState } from 'react';
import type { SavedAnswer, SavedAnswerInput } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useAddAnswer, useApplyEnabled, useDeleteAnswer, useOnce, usePatchAnswer, useSavedAnswers } from '@/api/hooks';
import { plural } from '@/lib/format';
import { ApiError, inputRefused } from '@/api/client';

const NOTE = 'text-xs text-muted-foreground';

/** Add or edit one answer. `onSave` rejects on a refusal, which stays here inline; the form closes only after a save. */
function AnswerForm({ start, busy, error, onType, onSave, onCancel }: { start: SavedAnswerInput; busy: boolean; error: Error | null; onType: (v: SavedAnswerInput) => void; onSave: (v: SavedAnswerInput) => void; onCancel: () => void }) {
  const [v, setState] = useState(start);
  const setV = (next: SavedAnswerInput) => { setState(next); onType(next); };
  const id = useId();
  const errId = `${id}-err`;
  // The API's 400 reads "field: message" and names one field; the duplicate 409 is the question's. Anything else marks neither (the text still describes both).
  const message = error?.message;
  const qBad = (error instanceof ApiError && error.status === 409) || (inputRefused(error) && error.message.startsWith('question:'));
  const aBad = inputRefused(error) && error.message.startsWith('answer:');
  const t = { question: v.question.trim(), answer: v.answer.trim() };
  return (
    <div className="grid gap-2 py-2.5">
      <div className="grid gap-1 text-sm font-medium"><label htmlFor={`${id}-q`}>Question</label><Input id={`${id}-q`} className="font-normal max-sm:h-10" aria-invalid={qBad || undefined} aria-describedby={message ? errId : undefined} value={v.question} onChange={(e) => setV({ ...v, question: e.target.value })} /></div>
      <div className="grid gap-1 text-sm font-medium"><label htmlFor={`${id}-a`}>Answer</label><Textarea id={`${id}-a`} rows={2} className="font-normal" aria-invalid={aBad || undefined} aria-describedby={message ? errId : undefined} value={v.answer} onChange={(e) => setV({ ...v, answer: e.target.value })} /></div>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={busy || !t.question || !t.answer} onClick={() => onSave(t)}>Save answer</Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
        {message && <span id={errId} role="alert" className="text-sm text-destructive">{message}</span>}
      </div>
    </div>
  );
}

/** Profile, Saved answers: question, how often it was used and where last, the answer; Edit, Delete, Add an answer. */
export function SavedAnswers() {
  const list = useSavedAnswers();
  const applyOn = useApplyEnabled(); // off: no agent or filling is named
  const add = useAddAnswer();
  const patch = usePatchAnswer();
  const del = useDeleteAnswer();
  const { once, pending } = useOnce();
  const [editing, setEditing] = useState<number | 'new' | null>(null);
  const [shown, setShown] = useState<Set<number>>(new Set()); // secret answers you chose to see
  const toggle = (id: number) => setShown((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n; });
  const open = (e: number | 'new' | null) => { add.reset(); patch.reset(); setEditing(e); };
  // What was typed in each form, so that opening another keeps it. Cancel and a landing save drop it.
  const drafts = useRef(new Map<number | 'new', SavedAnswerInput>());
  const typed = (key: number | 'new') => (v: SavedAnswerInput) => { drafts.current.set(key, v); };
  const cancel = (key: number | 'new') => () => { drafts.current.delete(key); open(null); };
  // A save closes its own form only, and not one typed in since it was sent.
  const landed = (key: number | 'new', sent: SavedAnswerInput) => {
    const d = drafts.current.get(key);
    if (d && (d.question.trim() !== sent.question || d.answer.trim() !== sent.answer)) return;
    drafts.current.delete(key);
    setEditing((e) => (e === key ? null : e));
  };
  if (list.isError && !list.data) return <p className="text-sm">Could not load your saved answers.</p>;
  if (!list.data) return <p className={NOTE}>Loading…</p>;
  const row = (a: SavedAnswer) => editing === a.id ? (
    <li key={a.id}>
      <AnswerForm start={drafts.current.get(a.id) ?? a} busy={pending(`edit-${a.id}`)} error={patch.error} onType={typed(a.id)} onCancel={cancel(a.id)}
        onSave={(b) => once(`edit-${a.id}`, async () => { await patch.mutateAsync({ id: a.id, ...b }); landed(a.id, b); })} />
    </li>
  ) : (
    <li key={a.id} className="grid gap-x-4 gap-y-1.5 py-2.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-start">
      <div className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">{a.question}
        <div className={`${NOTE} font-normal`}>Used {plural(a.uses, 'time')}{a.lastUsedOn && ` · last ${a.lastUsedOn}`}</div>
        {a.secret && <div className={`${NOTE} font-normal`}>{applyOn ? 'Looks secret: it fills only a question worded the same way, is never sent to the AI, and shows as (hidden) in records.' : 'Looks secret: it is never sent to the AI, and shows as (hidden) in records.'}</div>}
      </div>
      <div className="min-w-0 text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">
        {a.secret && !shown.has(a.id) ? <span className="text-muted-foreground">(hidden)</span> : a.answer}
        {a.secret && <Button size="sm" variant="link" className="ml-2 h-auto p-0" aria-label={`${shown.has(a.id) ? 'Hide' : 'Show'} answer to ${a.question}`} onClick={() => toggle(a.id)}>{shown.has(a.id) ? 'Hide' : 'Show'}</Button>}
      </div>
      <div className="flex gap-2">
        <Button size="sm" variant="outline" aria-label={`Edit ${a.question}`} onClick={() => open(a.id)}>Edit</Button>
        <Button size="sm" variant="ghost" className="text-destructive" aria-label={`Delete ${a.question}`} disabled={pending(`delete-${a.id}`)}
          onClick={() => once(`delete-${a.id}`, () => del.mutateAsync(a.id))}>Delete</Button>
      </div>
    </li>
  );
  return (
    <div className="max-sm:[&_button]:min-h-10">
      {list.data.length ? <ul className="divide-y">{list.data.map(row)}</ul> : <p className="text-sm">{applyOn ? 'No saved answers yet. When the agent asks you something on a form, tick Remember for next time.' : 'No saved answers yet.'}</p>}
      {editing === 'new' ? (
        <AnswerForm start={drafts.current.get('new') ?? { question: '', answer: '' }} busy={pending('add')} error={add.error} onType={typed('new')} onCancel={cancel('new')}
          onSave={(b) => once('add', async () => { await add.mutateAsync(b); landed('new', b); })} />
      ) : <Button variant="outline" className="mt-3" onClick={() => open('new')}>Add an answer</Button>}
    </div>
  );
}
