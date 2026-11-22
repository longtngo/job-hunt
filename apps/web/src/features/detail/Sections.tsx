import { useEffect, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { statusLabel } from '@/features/shared/MetaLine';
import { tier } from '@/features/shared/ScoreTile';
import { BREAKDOWN_KEYS, ResearchOutput, type JobDetail, type ScoreOutput } from '@jh/shared';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Textarea } from '@/components/ui/textarea';
import { usePatchJob, useRuns } from '@/api/hooks';
import { plural, shortDate } from '@/lib/format';
import { cn } from '@/lib/utils';
import { ViewOlder } from './RunHistory';

export const SECTIONS = ['why', 'rounds', 'jd', 'company', 'timeline', 'notes'] as const;
export type SectionKey = (typeof SECTIONS)[number];

export function Section({ title, summary, closed, onToggle, children }: { title: string; summary?: string; closed: boolean; onToggle: () => void; children: React.ReactNode }) {
  return (
    <Collapsible open={!closed} onOpenChange={onToggle} className="border-b">
      <CollapsibleTrigger className="group flex w-full cursor-pointer items-center gap-2 pt-3.5 pb-2.5 text-sm font-semibold">
        <ChevronRight className="size-3.5 text-muted-foreground transition-transform group-data-[state=open]:rotate-90" />
        <span data-testid="section-title">{title}</span>
        <span className="ml-auto text-xs font-normal text-muted-foreground">{summary}</span>
      </CollapsibleTrigger>
      <CollapsibleContent className="pb-4">{children}</CollapsibleContent>
    </Collapsible>
  );
}

const List = ({ title, items }: { title: string; items: string[] }) => (
  <div><b className="text-xs">{title}</b><ul className="my-1 list-disc pl-[18px]">{items.map((x) => <li key={x}>{x}</li>)}</ul></div>
);

const BREAKDOWN_LABEL: Record<(typeof BREAKDOWN_KEYS)[number], string> = { skills: 'Skills', level: 'Level', location: 'Location', pay: 'Pay', culture: 'Culture' };
const FILL = { hi: 'bg-hi', mid: 'bg-mid', lo: 'bg-lo' } as const;

function Breakdown({ b }: { b: NonNullable<ScoreOutput['breakdown']> }) {
  return (
    <ul aria-label="Fit breakdown" className="my-2 grid gap-1.5">
      {BREAKDOWN_KEYS.map((k) => {
        const v = Number(b[k].toFixed(1)); // band and width from what is displayed, as on the score tile
        return (
          <li key={k} className="grid grid-cols-[64px_minmax(0,1fr)_32px] items-center gap-2 text-[12.5px]">
            <span className="text-muted-foreground">{BREAKDOWN_LABEL[k]}</span>
            <div className="h-1.5 overflow-hidden rounded-sm bg-muted" aria-hidden><div data-testid="bar" className={cn('h-full', FILL[tier(v)])} style={{ width: `${Math.round(v * 10)}%` }} /></div>
            <span className="text-right tabular-nums">{v.toFixed(1)}</span>
          </li>
        );
      })}
    </ul>
  );
}

export function Why({ d }: { d: JobDetail }) {
  const s = d.scoreDetail;
  if (!s && d.unscored) return <p>No score yet. Re-score to get one.</p>;
  if (!s) return <p>Add your resume and preferences on the Profile page; every researched job then gets scored.</p>;
  return (
    <>
      <p>{s.rationale}</p>
      {s.breakdown && <Breakdown b={s.breakdown} />}
      <div className="grid grid-cols-2 gap-3"><List title="Strengths" items={s.strengths} /><List title="Gaps" items={s.gaps} /></div>
      {d.profileVersion != null && d.scoredAt && <p className="mt-2 text-xs text-muted-foreground">Scored {shortDate(d.scoredAt)} against profile v{d.profileVersion}.</p>}
      {s.dealbreakersHit.length > 0 && <p className="mt-2 text-xs text-lo">Dealbreaker hit: {s.dealbreakersHit.join(', ')}. Score capped at 2.</p>}
    </>
  );
}

// Source links open only for http(s); anything else is shown as plain text.
const isWeb = (u: string) => /^https?:\/\//i.test(u);
const FACT_LABEL: Record<ResearchOutput['facts'][number]['key'], string> = {
  size: 'Size', stage: 'Stage', employee_sentiment: 'Employee sentiment', customer_sentiment: 'Customer sentiment',
  interview_process: 'Interview process', benefits: 'Benefits', news: 'News',
};
const VS_POST = {
  confirmed: ['matches post', 'bg-hi-soft text-hi'],
  conflicting: ['conflicts with post', 'bg-mid-soft text-mid'],
  not_in_post: ['not in post', 'bg-muted text-muted-foreground'],
} as const;
// A title alone is not read by screen readers on a plain span, so the same sentence is also in the badge as hidden text.
const NOT_IN_POST = 'This fact came from research, not from the job post.';

export function Facts({ facts }: { facts: ResearchOutput['facts'] }) {
  return facts.map((f, i) => (
    <div key={i} className="my-1.5 rounded-md border px-2.5 py-2">
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="min-w-28 text-[12.5px] text-muted-foreground">{FACT_LABEL[f.key]}</span>
        <span>{f.value}</span>
        <span className={cn('rounded-full px-[7px] py-px text-[11.5px]', VS_POST[f.vsPost][1])} title={f.vsPost === 'not_in_post' ? NOT_IN_POST : undefined}>
          {VS_POST[f.vsPost][0]}
          {f.vsPost === 'not_in_post' && <span className="sr-only">: {NOT_IN_POST}</span>}
        </span>
      </div>
      {f.sources.length > 0 && (
        <div className="mt-1 flex flex-wrap gap-x-2.5 text-xs text-muted-foreground">
          {f.sources.map((u) => isWeb(u)
            ? <a key={u} href={u} target="_blank" rel="noopener noreferrer" className="text-primary underline">{u.replace(/^https?:\/\//i, '')}</a>
            : <span key={u}>{u}</span>)}
        </div>
      )}
    </div>
  ));
}

export const companySummary = (d: JobDetail) => {
  const f = d.research?.facts ?? [];
  const k = f.filter((x) => x.vsPost === 'conflicting').length;
  return d.research ? `${plural(f.length, 'fact')}, ${plural(k, 'conflict')}` : 'not researched';
};

export function Company({ d }: { d: JobDetail }) {
  const runs = useRuns(d.id, 'research', !!d.research);
  if (!d.research) return <p>No research yet.</p>;
  // The shown run is the newest finished one, so among finished runs its position k is the last, n.
  const done = (runs.data ?? []).filter((r) => r.state === 'done');
  const n = done.length;
  return (
    <>
      <Facts facts={d.research.facts} />
      {n > 1 && <p className="mt-2 text-xs text-muted-foreground">Research run {n} of {n}</p>}
      {n > 1 && <ViewOlder done={done} />}
    </>
  );
}

export function Description({ d }: { d: JobDetail }) {
  const p = d.parse;
  return (
    <>
      <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-1.5 text-[13px]">
        <dt className="text-muted-foreground">Technologies</dt>
        <dd className="flex flex-wrap gap-1">{(p?.technologies ?? []).map((t) => <span key={t} className="rounded-full bg-muted px-2 py-px text-xs">{t}</span>)}</dd>
        {/* Text the user pasted was read, not the link (often a login page); Open original post still opens the link. */}
        <dt className="text-muted-foreground">{d.pasted ? 'Source' : 'Link'}</dt>
        <dd className="break-all">{d.pasted ? 'Pasted text' : isWeb(d.url) ? <a href={d.url} target="_blank" rel="noopener noreferrer" className="text-primary underline">{d.url}</a> : d.url}</dd>
      </dl>
      {p ? <p className="mt-2 whitespace-pre-line">{p.description}</p> : <p>Not read yet.</p>}
      {!!p?.benefits.length && <p><b>Benefits listed:</b> {p.benefits.join(', ')}</p>}
    </>
  );
}

export function Timeline({ d }: { d: JobDetail }) {
  return (
    <ul className="my-1 ml-1 border-l-2">
      {d.timeline.map((e, i) => (
        <li key={i} className="py-0.5 pl-3 text-[13px]">
          <time className="mr-2 text-muted-foreground">{shortDate(e.at)}</time>
          {e.fromStatus ? `Moved to ${statusLabel(e.toStatus)}` : 'Link added'}{e.outcome && ` (${e.outcome})`}{e.note && `: ${e.note}`}
        </li>
      ))}
    </ul>
  );
}

const NOTES_DEBOUNCE_MS = 600;
// Saves 600 ms after the last keystroke. An edit still waiting when the box unmounts (section collapsed, sheet closed) is saved then.
export function Notes({ id, initial }: { id: number; initial: string }) {
  const [text, setText] = useState(initial);
  const patch = usePatchJob();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const dirty = useRef<string | null>(null);
  const save = useRef(() => undefined as void);
  save.current = () => { clearTimeout(timer.current); if (dirty.current !== null) patch.mutate({ id, notes: dirty.current }); dirty.current = null; };
  useEffect(() => () => save.current(), []);
  return (
    <Textarea
      aria-label="Notes" rows={3} value={text} placeholder="Anything you want to remember about this job"
      onChange={(e) => { setText(e.target.value); dirty.current = e.target.value; clearTimeout(timer.current); timer.current = setTimeout(() => save.current(), NOTES_DEBOUNCE_MS); }}
    />
  );
}
