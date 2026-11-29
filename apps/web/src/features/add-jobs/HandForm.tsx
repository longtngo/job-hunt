import { useId, useRef, useState } from 'react';
import { cn } from 'cn';
import { copy, MANUAL_MAX, shortSalary, urlKey } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { ApiError, NO_REASON } from '@/api/client';
import type { useCreateManual } from '@/api/hooks';
import { columnLabel } from '@/features/shared/MetaLine';
import { jobAndTitle, shortDate } from '@/lib/format';

export type HandDraft = { company: string; title: string; url: string; location: string; workMode: '' | 'Remote' | 'Hybrid' | 'Onsite'; salary: string; description: string; notes: string };
export const EMPTY_DRAFT: HandDraft = { company: '', title: '', url: '', location: '', workMode: '', salary: '', description: '', notes: '' };

type Key = keyof HandDraft;
const SALARY_HINT = 'Type it as posted; the card shows it short, like $177K/yr - $284K/yr.';
const NO_ANSWER = "Couldn't save the job: it did not go through. What you typed is kept.";
const opt = (s: string) => s.trim() || undefined;
// Saving disabled every field, so focus fell to <body>; the answer takes it. Module scope: a stable ref runs on mount only.
const take = (el: HTMLElement | null) => el?.focus();

export interface HandFormProps { draft: HandDraft; onDraft: (d: HandDraft) => void; onOpen: (id: number) => void; onAdded: (id: number) => void; onCancel: () => void; homeCity?: string | null; create: ReturnType<typeof useCreateManual> }

export function HandForm({ draft, onDraft, onOpen, onAdded, onCancel, homeCity = null, create }: HandFormProps) {
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const inFlight = useRef(false);
  const [errs, setErrs] = useState<Partial<Record<Key, string>>>({});
  const dup = create.data && 'duplicate' in create.data ? create.data : null;
  const err = create.error;
  // A 4xx carries the server's reason; anything else (no answer, a 5xx) has none worth showing.
  const errText = err && (err instanceof ApiError && err.status >= 400 && err.status < 500 ? `Couldn't save the job: ${(err.message === NO_REASON ? err.message.replace(/^T/, 't') : err.message).replace(/[.!?]$/, '')}. What you typed is kept.` : NO_ANSWER);
  const salary = draft.salary.trim();
  const short = shortSalary(salary, homeCity);

  const set = (k: Key) => (e: { target: { value: string } }) => {
    onDraft({ ...draft, [k]: e.target.value });
    setErrs(({ [k]: _, ...rest }) => rest);
    create.reset(); // a duplicate or error answered the old text; Save job asks again
  };

  const save = (anyway?: true) => {
    if (inFlight.current) return; // two presses before the fields disable would post twice (I12)
    const company = draft.company.trim(), title = draft.title.trim(), url = draft.url.trim();
    const e: Partial<Record<Key, string>> = {};
    if (!company) e.company = 'Enter the company.';
    if (!title) e.title = 'Enter the job title. It is how you find this job later.';
    if (url && 'invalid' in urlKey(url)) e.url = copy.notAJobLink;
    setErrs(e);
    const first = Object.keys(e)[0];
    if (first) return (form.current?.elements.namedItem(first) as HTMLElement | null)?.focus();
    inFlight.current = true;
    create.mutate(
      { company, title, url: opt(url), location: opt(draft.location), workMode: draft.workMode || undefined, salary: opt(draft.salary), description: opt(draft.description), notes: opt(draft.notes), anyway },
      { onSuccess: (r) => { if ('created' in r) onAdded(r.created.id); }, onSettled: () => { inFlight.current = false; } },
    );
  };

  const ctl = (k: Key) => ({
    id: id + k, name: k, value: draft[k], onChange: set(k), maxLength: k === 'workMode' ? undefined : MANUAL_MAX[k],
    'aria-invalid': errs[k] ? true : undefined, 'aria-describedby': errs[k] || k === 'url' || k === 'salary' ? `${id}${k}-m` : undefined,
  });
  const field = (k: Key, label: string, control: React.ReactNode, o: { optional?: true; full?: true; hint?: string } = {}) => (
    <div className={cn('grid min-w-0 content-start gap-1.5', o.full && 'sm:col-span-2')}>
      <Label htmlFor={id + k} className="block">{label}{o.optional && <span className="font-normal text-muted-foreground"> (optional)</span>}</Label>
      {control}
      {(errs[k] ?? o.hint) && <p id={`${id}${k}-m`} className={cn('text-xs', errs[k] ? 'text-destructive' : 'text-muted-foreground')}>{errs[k] ?? o.hint}</p>}
    </div>
  );

  return (
    <form ref={form} noValidate onSubmit={(e) => { e.preventDefault(); save(); }}>
      {/* contents: the fieldset natively disables every field and button (Buttons too) while saving; the form's grid lays the fields out. */}
      <fieldset disabled={create.isPending} className="contents">
        <div className="grid gap-3 sm:grid-cols-2">
          {field('company', 'Company', <Input placeholder="e.g. Datadog" aria-required="true" {...ctl('company')} />)}
          {field('title', 'Job title', <Input placeholder="e.g. Senior Software Engineer" aria-required="true" {...ctl('title')} />)}
          {field('url', 'Link to the post', <Input type="url" placeholder="e.g. https://example.com/jobs/123" {...ctl('url')} />, { optional: true, full: true, hint: 'Without a link, the detail panel has no Open original post or Re-read the post.' })}
          {field('location', 'Location', <Input {...ctl('location')} />, { optional: true })}
          {field('workMode', 'Work mode', (
            <select {...ctl('workMode')} className="h-8 w-full rounded-lg border border-input bg-transparent px-2 text-sm disabled:opacity-50">
              <option value="">Not listed</option>
              <option value="Remote">Remote</option>
              <option value="Hybrid">Hybrid</option>
              <option value="Onsite">On-site</option>
            </select>
          ), { optional: true })}
          {field('salary', 'Salary', <Input placeholder="e.g. $177,000 - $284,000" {...ctl('salary')} />, { optional: true, full: true, hint: short && short !== salary ? `On the card: ${short}` : SALARY_HINT })}
          {field('description', 'Description', <Textarea rows={3} className="max-h-48" {...ctl('description')} />, { optional: true, full: true })}
          {field('notes', 'Notes', <Textarea rows={2} className="max-h-48" {...ctl('notes')} />, { optional: true, full: true })}
          {dup && (
            <div role="alert" tabIndex={-1} ref={take} className="grid gap-2 rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50 bg-mid-soft px-3 py-2 text-mid sm:col-span-2">
              <p className="break-words"><strong>Already on your board:</strong> {jobAndTitle(dup.duplicate)}{dup.duplicate.archived ? ', archived.' : `, in ${columnLabel(dup.duplicate.status)}${dup.duplicate.outcome ? ` (${dup.duplicate.outcome})` : ''} since ${shortDate(dup.duplicate.statusChangedAt)}.`}</p>
              <div className="flex flex-wrap gap-1.5">
                <Button type="button" size="sm" variant="outline" onClick={() => onOpen(dup.duplicate.id)}>Open it</Button>
                {!dup.sameLink && <Button type="button" size="sm" variant="outline" onClick={() => save(true)}>Add anyway</Button>}
              </div>
            </div>
          )}
          {errText && <p role="alert" tabIndex={-1} ref={take} className="rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50 bg-lo-soft px-3 py-2 break-words text-lo sm:col-span-2">{errText}</p>}
        </div>
        <DialogFooter className="mt-4 flex-row justify-end">
          <Button type="button" variant="outline" disabled={create.isPending} onClick={onCancel}>Cancel</Button>
          <Button type="submit" disabled={!!dup || create.isPending}>{create.isPending ? 'Saving…' : err ? 'Try again' : 'Save job'}</Button>
        </DialogFooter>
      </fieldset>
    </form>
  );
}
