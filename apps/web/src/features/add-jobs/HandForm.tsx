import { useId, useRef, useState } from 'react';
import { outcomeWord } from '@/lib/company';
import { useQueryClient } from '@tanstack/react-query';
import { InfoIcon } from 'lucide-react';
import { cn } from 'cn';
import { copy, MANUAL_MAX, shortSalary, urlKey, type JobsData } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { ApiError, NO_REASON } from '@/api/client';
import type { useCreateManual } from '@/api/hooks';
import { BOX, CONTROL, SELECT, WARN } from '@/features/profile/SettingRow';
import { jobAndTitle, shortDate } from '@/lib/format';
import { placeName } from './where';

export type HandDraft = { company: string; title: string; url: string; location: string; workMode: '' | 'Remote' | 'Hybrid' | 'Onsite'; salary: string; description: string; notes: string };
export const EMPTY_DRAFT: HandDraft = { company: '', title: '', url: '', location: '', workMode: '', salary: '', description: '', notes: '' };

type Key = keyof HandDraft;
// What the duplicate check read: a change to one of these asks it again.
const ASKED: Key[] = ['company', 'title', 'url'];
const SALARY_HINT = 'Type it as posted; the card shows it short, like $177K/yr - $284K/yr.';
const NO_ANSWER = "Couldn't save the job: it did not go through. What you typed is kept.";
const opt = (s: string) => s.trim() || undefined;
// The answer is read out from where it lands: it takes focus. Module scope: a stable ref runs on mount only.
const take = (el: HTMLElement | null) => el?.focus();

export interface HandFormProps { draft: HandDraft; onDraft: (d: HandDraft) => void; onOpen: (id: number) => void; onAdded: (id: number) => void; onCancel: () => void; /** Given while something is typed. */ onClear?: () => void; homeCity?: string | null; create: ReturnType<typeof useCreateManual> }

export function HandForm({ draft, onDraft, onOpen, onAdded, onCancel, onClear, homeCity = null, create }: HandFormProps) {
  const id = useId();
  const qc = useQueryClient();
  const form = useRef<HTMLFormElement>(null);
  const inFlight = useRef(false);
  const [errs, setErrs] = useState<Partial<Record<Key, string>>>({});
  const dup = create.data && 'duplicate' in create.data ? create.data : null;
  const err = create.error;
  // A 4xx carries the server's reason; anything else (no answer, a 5xx) has none worth showing.
  const errText = err && (err instanceof ApiError && err.status >= 400 && err.status < 500 ? `Couldn't save the job: ${(err.message === NO_REASON ? err.message.replace(/^T/, 't') : err.message).replace(/[.!?]$/, '')}. What you typed is kept.` : NO_ANSWER);
  const salary = draft.salary.trim();
  const short = shortSalary(salary, homeCity);

  const busy = create.isPending;
  const set = (k: Key) => (e: { target: { value: string } }) => {
    if (busy) return; // read-only, not disabled: focus stays where it is
    onDraft({ ...draft, [k]: e.target.value });
    setErrs(({ [k]: _, ...rest }) => rest);
    // An error answered the old text. The note about a job you have stays unless what it was found by changes.
    if (err || ASKED.includes(k)) create.reset();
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
    // Add anyway goes with its note: focus to the button that says Saving.
    if (anyway) form.current?.querySelector<HTMLElement>('[type="submit"]')?.focus();
    // Not `mutate`'s own callbacks: they are dropped if the form is gone when the answer lands, and a saved job must let its draft go.
    create.mutateAsync({ company, title, url: opt(url), location: opt(draft.location), workMode: draft.workMode || undefined, salary: opt(draft.salary), description: opt(draft.description), notes: opt(draft.notes), anyway })
      .then((r) => { if ('created' in r) onAdded(r.created.id); }, () => undefined) // the form shows the refusal
      .finally(() => { inFlight.current = false; });
  };

  const box = cn(CONTROL, BOX);
  const ctl = (k: Key) => ({
    id: id + k, name: k, value: draft[k], onChange: set(k), maxLength: k === 'workMode' ? undefined : MANUAL_MAX[k],
    ...(k === 'workMode' ? { 'aria-disabled': busy || undefined } : { readOnly: busy }),
    'aria-invalid': errs[k] ? true : undefined, 'aria-describedby': errs[k] || k === 'url' || k === 'salary' ? `${id}${k}-m` : undefined,
  });
  const field = (k: Key, label: string, control: React.ReactNode, o: { full?: true; hint?: string } = {}) => (
    <div className={cn('grid min-w-0 content-start gap-1.5', o.full && 'sm:col-span-2')}>
      <Label htmlFor={id + k} className="block">{label}</Label>
      {control}
      {(errs[k] ?? o.hint) && <p id={`${id}${k}-m`} className={cn('text-xs', errs[k] ? 'text-destructive' : 'text-muted-foreground')}>{errs[k] ?? o.hint}</p>}
    </div>
  );

  return (
    <form ref={form} noValidate onSubmit={(e) => { e.preventDefault(); save(); }}>
        <div className="grid gap-3 sm:grid-cols-2">
          {field('company', 'Company', <Input className={box} placeholder="e.g. Datadog" aria-required="true" {...ctl('company')} />, { full: true })}
          {field('title', 'Job title', <Input className={box} placeholder="e.g. Senior Software Engineer" aria-required="true" {...ctl('title')} />, { full: true })}
          {field('location', 'Place', <Input className={box} {...ctl('location')} />)}
          {field('workMode', 'Work mode', (
            <select {...ctl('workMode')} className={cn(SELECT, 'w-full')}>
              <option value="">Not sure</option>
              <option value="Remote">Remote</option>
              <option value="Hybrid">Hybrid</option>
              <option value="Onsite">On-site</option>
            </select>
          ))}
          {field('salary', 'Pay', <Input className={box} placeholder="e.g. $177,000 - $284,000" {...ctl('salary')} />, { hint: short && short !== salary ? `On the card: ${short}` : SALARY_HINT })}
          {field('url', 'Link to the post', <Input className={box} type="url" placeholder="e.g. https://example.com/jobs/123" {...ctl('url')} />, { hint: 'Without a link, the job has no Open post or Read the post again.' })}
          {field('description', 'Description', <Textarea rows={3} className={cn('max-h-48', BOX)} {...ctl('description')} />, { full: true })}
          {field('notes', 'Notes', <Textarea rows={2} className={cn('max-h-48', BOX)} {...ctl('notes')} />, { full: true })}
          {dup && (
            <div role="alert" tabIndex={-1} ref={take} className="flex gap-2 rounded-lg bg-new-soft px-3 py-2.5 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:col-span-2">
              <InfoIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-new" />
              <div className="grid min-w-0 gap-2">
                <p className="wrap-anywhere"><strong>You already have this job:</strong> {jobAndTitle(dup.duplicate)}{dup.duplicate.archived ? ', archived.' : `, in ${placeName(qc.getQueryData<JobsData>(['jobs']), dup.duplicate)}${outcomeWord(dup.duplicate) && ` (${outcomeWord(dup.duplicate)})`} since ${shortDate(dup.duplicate.statusChangedAt)}.`}</p>
                <div className="flex flex-wrap gap-1.5">
                  <Button type="button" variant="outline" className={CONTROL} onClick={() => onOpen(dup.duplicate.id)}>Open it</Button>
                  {!dup.sameLink && <Button type="button" variant="outline" className={CONTROL} onClick={() => save(true)}>Add anyway</Button>}
                </div>
              </div>
            </div>
          )}
          {errText && <p role="alert" tabIndex={-1} ref={take} className={cn(WARN, 'break-words outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:col-span-2')}>{errText}</p>}
        </div>
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          {onClear && <Button type="button" variant="ghost" className={cn(CONTROL, 'mr-auto')} disabled={busy} onClick={() => { setErrs({}); create.reset(); onClear(); }}>Clear</Button>}
          <Button type="button" variant="outline" className={CONTROL} disabled={create.isPending} onClick={onCancel}>Cancel</Button>
          <Button type="submit" className={CONTROL} disabled={!!dup || create.isPending}>{create.isPending ? 'Saving…' : err ? 'Try again' : 'Save job'}</Button>
        </div>
    </form>
  );
}
