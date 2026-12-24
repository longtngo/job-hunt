import { useEffect, useState } from 'react';
import { Ban, FileText, Folder, Globe, Layers, LoaderCircle, Search, Wrench, X, type LucideIcon } from 'lucide-react';
import type { ToolCall } from '@jh/shared';
import { cn } from '@/lib/utils';
import { detailOf, reasonOf, secs, summaryOf, verbOf } from './liveTrace';

const ICONS: Record<string, LucideIcon> = { 'reports.search': Search, 'reports.read': FileText, 'web.search': Globe };
const iconOf = (c: ToolCall) => (c.status === 'denied' ? Ban : ICONS[`${c.source}.${c.tool}`] ?? Wrench);
/** A call that went wrong: a stopped one did not, it keeps its running look. */
const bad = (c: ToolCall) => c.status === 'failed' && c.reason?.code !== 'stopped';

const ROW = 'flex min-h-6 w-full items-center gap-1.5 rounded-md px-0.5 text-left text-[13.5px] text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary';
const Spin = () => <LoaderCircle aria-label="Running" className="size-3 animate-spin" />;
const Cross = () => <X aria-label="Failed" className="size-3 text-lo" />;

function Row({ c }: { c: ToolCall }) {
  const [open, setOpen] = useState(false);
  const Icon = iconOf(c);
  const why = !open && (c.status === 'failed' || c.status === 'denied') ? reasonOf(c) : null; // opened, detailOf carries it
  return (
    <>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={cn(ROW, c.status === 'denied' && 'text-mid')}>
        <Icon className={cn('size-4 shrink-0 opacity-80', bad(c) && 'text-lo opacity-60', c.status === 'denied' && 'text-mid')} />
        <span className="min-w-0 flex-1">
          <span className="block truncate">{verbOf(c)} <code className="text-foreground/85">{c.arg}</code></span>
          {why && <span className="block text-xs">{why}</span>}
        </span>
        <span className="inline-flex shrink-0 items-center gap-1 text-xs tabular-nums">
          {c.status === 'running' ? <Spin /> : <>{c.status !== 'denied' && c.ms != null && secs(c.ms)}{bad(c) && <Cross />}</>}
        </span>
      </button>
      {open && <div className="grid gap-0.5 pl-8 text-xs text-muted-foreground [overflow-wrap:anywhere]">{detailOf(c).map((l, i) => <span key={i}>{l}</span>)}</div>}
    </>
  );
}

const useSeconds = (startedAt: number) => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [startedAt]);
  return Math.max(0, Math.floor((now - startedAt) / 1000));
};

/** What the answer is doing and for how many seconds, ticking from `startedAt`: shown while the answer is coming, below its text.
 * The words alone are read out, when they change; the seconds are not. */
export function Working({ startedAt, label }: { startedAt: number; label: string }) {
  const s = useSeconds(startedAt);
  return (
    <p className="flex items-center gap-2 px-0.5 text-xs text-muted-foreground">
      <span aria-hidden="true" className="flex gap-0.5">{[0, 150, 300].map((d) => <i key={d} className="size-1 animate-pulse rounded-full bg-current motion-reduce:animate-none" style={{ animationDelay: `${d}ms` }} />)}</span>
      <span><span role="status">{label}</span><span aria-hidden="true" className="tabular-nums">{`, ${s}s`}</span></span>
    </p>
  );
}

/** The calls of one answer, outside its text: one row, or a summary that opens to the list. Live: the current call, with the count before it. */
export function WorkLog({ calls, live }: { calls: ToolCall[]; live?: boolean }) {
  const [open, setOpen] = useState(false);
  if (!calls.length) return null;
  if (calls.length === 1 && !live) return <Row c={calls[0]} />;

  const cur = calls.at(-1)!;
  const sum = live ? null : summaryOf(calls);
  const Icon = live ? iconOf(cur) : new Set(calls.map((c) => c.source)).size > 1 ? Layers : iconOf(calls[0]);
  const listed = live ? calls.slice(0, -1) : calls;
  const done = calls.slice(0, -1).filter((c) => c.status === 'done').length; // the done calls before the current one
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-0.5">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={cn(ROW, 'items-start')}>
        <Icon className={cn('mt-1 size-4 shrink-0 opacity-80', sum?.failed && 'text-lo opacity-60')} />
        <span className="min-w-0 flex-1 py-0.5">
          {live ? <span className="live-tool-shine block truncate">{verbOf(cur)} <code>{cur.arg}</code></span> : <span className="block">{sum!.label}</span>}
          {sum && sum.folders.length > 0 && <span className="flex items-center gap-1 text-xs opacity-85"><Folder className="size-3" />{sum.folders.join(', ')}</span>}
        </span>
        <span className="inline-flex shrink-0 items-center gap-1 pt-0.5 text-xs tabular-nums">
          {live ? <>{done > 0 && `${done} done`}<Spin /></> : sum!.trailing}
        </span>
      </button>
      {open && listed.length > 0 && <div role="region" aria-label="Tool calls" className="grid max-h-[18rem] grid-cols-[minmax(0,1fr)] gap-0.5 overflow-auto pl-4">{listed.map((c) => <Row key={c.id} c={c} />)}</div>}
    </div>
  );
}
