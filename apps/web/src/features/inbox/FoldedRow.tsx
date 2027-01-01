import { useRef, useState, type MouseEvent } from 'react';
import { Undo2Icon } from 'lucide-react';
import { copy, type FoldedLink } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { useTakeOut } from '@/features/shared/use-take-out';
import { linkNamed, standingOf } from '@/lib/folded';
import { companyLabel, jobInSentence, linkLabel, siteName } from '@/lib/format';
import { focusAfterUndo } from '@/lib/return-focus';
import { cn } from '@/lib/utils';
import { ICON, type RowActs } from './JobRow';

/** A link folded into a job you have (backlog 289): what it is and whose it is, and Different job. Its text wraps, nothing is cut. */
export function FoldedRow({ link: l, selected, acts, reveal }: { link: FoldedLink; selected: boolean; acts: RowActs; /** Opens its group, for an Undo. */ reveal: () => void }) {
  const takeOut = useTakeOut();
  const busy = useRef(false);
  const [out, setOut] = useState(false);
  const named = linkNamed(l);
  const title = l.title ?? (l.company ? '' : linkLabel(l.url));
  const press = (e: MouseEvent) => {
    e.stopPropagation(); // not an opening of the row
    if (busy.current || !acts.begin(e)) return;
    busy.current = true;
    setOut(true);
    void takeOut(named, copy.rejected.undoBack(jobInSentence(named, true)), (back) => {
      reveal();
      focusAfterUndo(`article[data-job-id="${l.jobId}"]`, back);
    }).finally(() => { busy.current = false; setOut(false); acts.end(); });
  };
  return (
    <article
      data-job-id={l.jobId}
      data-link=""
      tabIndex={0}
      aria-current={selected || undefined}
      onClick={() => acts.open(l.jobId)}
      onKeyDown={(e) => { if (e.target === e.currentTarget && e.key === 'Enter') { e.preventDefault(); acts.open(l.jobId); } }}
      className={cn('flex cursor-pointer items-center gap-3 border-b px-4 py-2 outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset', selected && 'bg-accent hover:bg-accent')}
    >
      <div className="min-w-0 flex-1 wrap-anywhere">
        <div className="font-semibold">{companyLabel(named)}</div>
        <div>{title}</div>
        <div className="text-xs text-muted-foreground">{copy.folded.line(siteName(l.url), l.confidence, standingOf(l.into))}</div>
      </div>
      <Button variant="ghost" className={`${ICON} shrink-0`} data-act="different" disabled={out} aria-label={`${copy.folded.different}: ${[jobInSentence(named), l.title].filter(Boolean).join(', ')}`} title={copy.folded.different} onClick={press}><Undo2Icon /></Button>
    </article>
  );
}
