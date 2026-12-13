import { useId, useState } from 'react';
import { applyCopy, type ApplyReviewAt, type ApplyStop, type ProfileData } from '@jh/shared';
import { inputRefused } from '@/api/client';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { usePutProfile, useProfile } from '@/api/hooks';
import { cn } from '@/lib/utils';

const CARD = 'mb-4 grid gap-2 rounded-xl border bg-card p-4';
const NOTE = 'text-xs text-muted-foreground';

type Key = 'applyStop' | 'applyReviewAt';
type Opt<V> = [value: V, title: string, desc?: string];
const STOP: Opt<ApplyStop>[] = [
  ['always', 'Always stop and let me check', applyCopy.settings.always],
  ['unsure', 'Stop only when I answered something or the agent was unsure (default)', applyCopy.settings.unsure],
  ['never', 'Never stop, submit right away', applyCopy.settings.never],
];
const REVIEW_AT: Opt<ApplyReviewAt>[] = [['page', 'Check each page'], ['end', 'Check once, before Submit']];

/** One radio group that saves on change. While its PUT is in flight it shows the choice being saved; a refused one goes back to the
 * saved choice by itself (the profile was never changed) and says so. Radios, not useOnce buttons: a second pick must not be dropped. */
function Choice<K extends Key>({ k, title, opts, saved, children }: { k: K; title: string; opts: Opt<ProfileData[K]>[]; saved: ProfileData[K]; children?: (shown: ProfileData[K]) => React.ReactNode }) {
  const put = usePutProfile();
  const id = useId();
  const shown = ((put.isPending && put.variables?.[k]) || saved) as ProfileData[K];
  return (
    <div role="radiogroup" aria-labelledby={`${id}-h`} className={CARD}>
      <h3 id={`${id}-h`} className="text-base font-semibold">{title}</h3>
      {opts.map(([v, t, d], i) => (
        <label key={v} className={cn('flex cursor-pointer items-start gap-2.5 rounded-lg border px-2.5 py-2 text-sm max-sm:min-h-10', shown === v && 'border-primary')}>
          <input type="radio" name={id} className="mt-1" checked={shown === v} aria-labelledby={`${id}-${i}`} aria-describedby={d ? `${id}-${i}-d` : undefined}
            onChange={() => put.mutate({ [k]: v } as Partial<Pick<ProfileData, Key>>)} />
          <span><b id={`${id}-${i}`}>{t}</b>{d && <span id={`${id}-${i}-d`} className={cn(NOTE, 'block')}>{d}</span>}</span>
        </label>
      ))}
      {children?.(shown)}
      {put.isError && <p role="alert" className="text-sm text-destructive">Could not save: {put.error.message.replace(/\.$/, '')}. Your choice was undone.</p>}
    </div>
  );
}

/** Saves when the field is committed (blur, or Enter), never per keystroke; the server checks 1-120 and its 400 shows here. */
function KeepOpen({ saved }: { saved: number }) {
  const put = usePutProfile();
  const [draft, setDraft] = useState<string | null>(null); // what you typed, until it saves
  // ponytail: a value typed and never committed (the tab closes with focus still in the field) is not saved; blur covers leaving by click or Tab.
  const commit = () => {
    if (draft === null) return;
    if (Number(draft) === saved) return setDraft(null); // saved is 1-120, so a blank (0) is never equal
    put.mutate({ applyKeepOpenMin: Number(draft) }, { onSuccess: () => setDraft(null) });
  };
  const bad = put.isError && draft !== null;
  return (
    <div className={CARD}>
      <h3 className="text-base font-semibold"><label htmlFor="keep-open">A stopped form stays open for</label></h3>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Input id="keep-open" type="number" min={1} max={120} className="w-20 max-sm:h-10" aria-invalid={(bad && inputRefused(put.error)) || undefined} aria-describedby={bad ? 'keep-open-note keep-open-err' : 'keep-open-note'}
          value={draft ?? String(saved)} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
        <span>minutes since you last used it</span>
      </div>
      <p id="keep-open-note" className={NOTE}>1 to 120. Each click or key in the form starts it again. When it runs out the tab closes and the application is not submitted.</p>
      {bad && <p id="keep-open-err" role="alert" className="text-sm text-destructive">{put.error.message.replace(/^applyKeepOpenMin: /, "")}</p>}
    </div>
  );
}

export function ApplySettings() {
  const { data: p, isError } = useProfile();
  if (isError && !p) return <div className="p-4 text-sm">Could not load your settings.</div>;
  if (!p) return <div className="p-4"><Skeleton className="h-40 w-full" /></div>;
  return (
    <div className="w-full">
      <h2 className="text-lg font-semibold">Apply for me</h2>
      <p className="mb-3 text-sm text-muted-foreground">How the agent applies for you.</p>
      <Choice k="applyStop" title="Before Submit" opts={STOP} saved={p.applyStop}>
        {(shown) => shown === 'never' && <div className="rounded-lg bg-lo-soft px-3.5 py-2.5 text-sm text-lo">Applications will be sent without you seeing them first. A wrong answer cannot be taken back.</div>}
      </Choice>
      <Choice k="applyReviewAt" title="Pages it checks with you" opts={REVIEW_AT} saved={p.applyReviewAt}>
        {() => <p className={NOTE}>Some sites send each page as you go, so earlier pages may reach the employer before you check.</p>}
      </Choice>
      <KeepOpen saved={p.applyKeepOpenMin} />
    </div>
  );
}
