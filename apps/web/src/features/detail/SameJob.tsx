import { useId, useRef, useState } from 'react';
import { SearchIcon } from 'lucide-react';
import { copy, type JobDetail, type JobPick, type JobRef, type LinkResult } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { usePicks, useSameAs } from '@/api/hooks';
import { jobInSentence } from '@/lib/format';
import { useOwnRedraw } from '@/lib/too-soon';

const words = copy.links;
/** A job in a sentence of backlog 69: its title, then its company. */
export const titled = (o: Pick<JobRef, 'title' | 'company' | 'companySource' | 'via' | 'url'>) => [o.title, jobInSentence(o)].filter(Boolean).join(', ');

/** The jobs to pick from: the same company first, closest title first, with a search over all of them. */
function JobPicker({ jobId, disabled, onPick }: { jobId: number; disabled: boolean; onPick: (job: JobPick) => void }) {
  const picks = usePicks(jobId);
  const [q, setQ] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const [, soon] = useOwnRedraw({ ms: 350, keys: true });
  const wanted = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const all = picks.data ? [...picks.data.near, ...picks.data.rest] : [];
  const hits = wanted.length ? all.filter((j) => wanted.every((w) => `${j.title}, ${j.company}`.toLowerCase().includes(w))) : null;
  const row = (j: JobPick) => (
    <li key={j.id}>
      <button
        type="button" data-pick={j.id} aria-disabled={disabled || undefined} onClick={(e) => { if (!disabled && !soon(e)) onPick(j); }}
        className="block min-h-11 w-full cursor-pointer rounded-md px-2 py-1.5 text-left outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 aria-disabled:opacity-60"
      >
        <span className="line-clamp-4 font-medium wrap-anywhere">{j.title}</span>
        <span className="block text-xs text-muted-foreground wrap-anywhere">{[j.company, j.standing, j.site].join(' · ')}</span>
      </button>
    </li>
  );
  const head = (text: string) => <h3 className="px-2 pt-2 text-xs font-semibold text-muted-foreground wrap-anywhere">{text}</h3>;
  // Arrow keys walk the search box and the rows; Enter in the box takes the only result.
  const keys = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && e.target instanceof HTMLInputElement && hits?.length === 1 && !disabled) { e.preventDefault(); onPick(hits[0]!); }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const stops = [...box.current!.querySelectorAll<HTMLElement>('input, [data-pick]')];
    const at = stops.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    e.preventDefault();
    stops[Math.min(Math.max(at + (e.key === 'ArrowDown' ? 1 : -1), 0), stops.length - 1)]!.focus();
  };
  return (
    <div ref={box} onKeyDown={keys} className="grid min-h-0 gap-2">
      <label className="relative block">
        <span className="sr-only">{words.searchName}</span>
        <SearchIcon aria-hidden className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input autoFocus value={q} placeholder={words.search} autoComplete="off" className="h-9 pl-8 compact:h-11" onChange={(e) => setQ(e.target.value)} />
      </label>
      <p role="status" className="sr-only">{hits ? words.count(hits.length) : ''}</p>
      {/* One height while typing, so the dialog does not jump. */}
      <div className="h-[min(24rem,50dvh)] overflow-y-auto">
        {picks.isPending ? <><p role="status" className="px-2 text-muted-foreground">{words.loading}</p><div aria-hidden className="grid gap-2 p-2">{[80, 55, 70, 45].map((w) => <Skeleton key={w} className="h-5" style={{ width: `${w}%` }} />)}</div></>
          : picks.isError ? <p role="alert" className="px-2">{words.listFailed} <Button variant="link" className="h-auto p-0 underline compact:min-h-11" onClick={() => void picks.refetch()}>{copy.otherPosts.tryAgain}</Button></p>
          : hits ? (hits.length ? <ul>{hits.map(row)}</ul> : <p className="px-2 py-1.5 text-muted-foreground wrap-anywhere">{words.noMatch(q.trim())}</p>)
          : (
            <>
              {picks.data.near.length ? <>{head(words.near(picks.data.company!))}<ul>{picks.data.near.map(row)}</ul></> : <p className="px-2 py-1.5 text-muted-foreground wrap-anywhere">{words.noneNear(picks.data.company)}</p>}
              {!!picks.data.rest.length && <>{head(words.rest)}<ul>{picks.data.rest.map(row)}</ul></>}
            </>
          )}
      </div>
    </div>
  );
}

/** Why a job stays a job of its own, and, when it can be done, the other way round. `other`: the job that would become its post. */
export function KeptNote({ kept, other, busy, onReverse, onCancel }: { kept: Extract<LinkResult, { state: 'kept' }>; other: string; busy: boolean; onReverse: () => void; onCancel: () => void }) {
  return (
    <div role="alert" className="grid gap-2">
      <p className="wrap-anywhere">{words.kept[kept.why](titled(kept.job))}{kept.reverse && ` ${words.reverseAsk(other)}`}</p>
      <div className="flex flex-wrap gap-2">
        {kept.reverse && <Button variant="outline" className="min-h-9 compact:min-h-11" disabled={busy} onClick={onReverse}>{words.reverse}</Button>}
        <Button variant="ghost" className="min-h-9 compact:min-h-11" disabled={busy} onClick={onCancel}>{words.cancel}</Button>
      </div>
    </div>
  );
}

/** "Same job as another..." in a job's menu. `onDone`: what it came to; `other`: the picked job's title when that one became a post, null for this one. */
export function SameJobDialog({ d, onDone, onClose, onCloseAutoFocus }: { d: JobDetail; onDone: (r: Extract<LinkResult, { state: 'linked' }>, other: string | null) => void; onClose: () => void; onCloseAutoFocus: (e: Event) => void }) {
  const same = useSameAs();
  const about = useId();
  const [asked, setAsked] = useState<{ pick: JobPick; kept: Extract<LinkResult, { state: 'kept' }> } | null>(null);
  const send = (id: number, into: number, pick: JobPick) => same.mutate({ id, into }, {
    onSuccess: (r) => { if (r.state === 'linked') onDone(r, id === d.id ? null : pick.title); else if (r.state === 'kept') setAsked({ pick, kept: r }); },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent aria-describedby={about} onCloseAutoFocus={onCloseAutoFocus} className="sm:max-w-md max-[640px]:top-auto max-[640px]:bottom-0 max-[640px]:max-w-full max-[640px]:translate-y-0 max-[640px]:rounded-b-none max-[640px]:pb-[calc(1rem+env(safe-area-inset-bottom))]">
        <DialogHeader><DialogTitle>{words.which}</DialogTitle><DialogDescription id={about}>{words.becomes}</DialogDescription></DialogHeader>
        {same.isError && <p role="alert" className="text-lo">{words.saveFailed} {same.error.message}</p>}
        {asked
          ? <KeptNote kept={asked.kept} other={[asked.pick.title, asked.pick.company].join(', ')} busy={same.isPending} onReverse={() => send(asked.pick.id, d.id, asked.pick)} onCancel={() => setAsked(null)} />
          : <JobPicker jobId={d.id} disabled={same.isPending} onPick={(pick) => send(d.id, pick.id, pick)} />}
      </DialogContent>
    </Dialog>
  );
}
