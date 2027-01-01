import { useEffect, useId, useRef, useState } from 'react';
import { copy, type JobDetail, type LinkResult } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useLinkPost, useSameAs } from '@/api/hooks';
import { jobAndStanding } from '@/lib/folded';
import { isWeb } from '@/lib/format';
import { KeptNote, titled } from './SameJob';

const words = copy.links;
type Linked = Extract<LinkResult, { state: 'linked' }>;
/** What the box says under the link: a fault of it, or a question about it. */
type Said = { fault: string } | Exclude<LinkResult, Linked> | null;
/** An address copied without its scheme is one all the same. */
const asLink = (text: string) => (/^[\w-]+(\.[\w-]+)+(:\d+)?([/?#]|$)/.test(text) ? `https://${text}` : text);

/** The box behind the plus of "Other posts of this job" (backlog 69). `onAdded`: what to say of it. `onMine`: this job became a post of that one.
 * `onHere`: the row that has the link already, null once that is no longer said. */
export function AddLink({ d, onAdded, onMine, onHere, onNot, onClose }: {
  d: JobDetail; onAdded: (r: Linked, text: string) => void; onMine: (r: Linked) => void; onHere: (urlKey: string | null) => void; onNot: () => void; onClose: () => void;
}) {
  const link = useLinkPost();
  const same = useSameAs();
  const busy = link.isPending || same.isPending;
  const [url, setUrl] = useState('');
  const [said, setSaid] = useState<Said>(null);
  const id = useId();
  const input = useRef<HTMLInputElement>(null), first = useRef<HTMLButtonElement>(null);
  useEffect(() => input.current?.focus(), []);
  // A question takes the cursor to its first answer.
  useEffect(() => { if (said && 'state' in said && said.state !== 'here') first.current?.focus(); }, [said]);
  const say = (s: Said) => { setSaid(s); onHere(s && 'state' in s && s.state === 'here' ? s.urlKey : null); };
  const send = (confirm?: number) => {
    if (busy) return;
    const text = asLink(url.trim());
    if (!isWeb(text)) { say({ fault: words.notALink }); return input.current?.focus(); }
    say(null);
    link.mutate({ id: d.id, url: text, confirm }, {
      onSuccess: (r) => {
        if (r.state !== 'linked') return say(r);
        const was = said && 'state' in said && said.state === 'job' ? said.job : null;
        onAdded(r, was ? words.addedSame(r.site, was.title) : r.from ? words.moved(r.from.title) : words.added(r.site));
      },
      onError: (e) => { say({ fault: 'status' in e && e.status === 400 ? words.notALink : words.failed }); input.current?.focus(); },
    });
  };
  const ask = said && 'state' in said ? said : null;
  const fault = said && 'fault' in said ? said.fault : ask?.state === 'here' ? words.here : null;
  const answer = 'min-h-9 compact:min-h-11';
  return (
    <div className="my-2 grid gap-2 rounded-lg border p-3" onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); if (!busy) onClose(); } }}>
      <form className="grid gap-1.5" onSubmit={(e) => { e.preventDefault(); send(); }}>
        <label htmlFor={id}>{words.label}</label>
        <div className="flex flex-wrap gap-2">
          <Input ref={input} id={id} inputMode="url" placeholder="https://" autoComplete="off" value={url} readOnly={busy} aria-invalid={!!fault} aria-describedby={fault ? `${id}-said` : undefined}
            className="h-9 min-w-40 flex-1 basis-64 compact:h-11 max-sm:basis-full" onChange={(e) => { setUrl(e.target.value); say(null); }} />
          <Button type="submit" className={answer} disabled={busy}>{words.addIt}</Button>
          <Button variant="outline" className={answer} disabled={busy} onClick={onClose}>{words.cancel}</Button>
        </div>
      </form>
      {busy && <p role="status" className="text-muted-foreground">{words.adding}</p>}
      {fault && <p id={`${id}-said`} role="alert" className="text-lo">{fault}</p>}
      {!busy && (ask?.state === 'post' || ask?.state === 'job') && (
        <div role="alert" className="grid gap-2">
          <p className="wrap-anywhere">{ask.state === 'post' ? words.onAnother : words.aJob}{ask.state === 'post' ? titled(ask.job) : jobAndStanding(ask.job)}.</p>
          <div className="flex flex-wrap gap-2">
            <Button ref={first} variant="outline" className={answer} onClick={() => send(ask.job.id)}>{ask.state === 'post' ? words.move : words.same}</Button>
            <Button variant="outline" className={answer} onClick={ask.state === 'post' ? onClose : onNot}>{ask.state === 'post' ? words.leave : words.different}</Button>
          </div>
        </div>
      )}
      {ask?.state === 'kept' && <KeptNote kept={ask} other={titled({ ...d, title: d.title ?? '' })} busy={busy} onCancel={onClose}
        onReverse={() => same.mutate({ id: d.id, into: ask.job.id }, { onSuccess: (r) => { if (r.state === 'linked') onMine(r); else say(r); }, onError: () => say({ fault: words.saveFailed }) })} />}
    </div>
  );
}
