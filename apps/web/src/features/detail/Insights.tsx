import { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { INSIGHTS, leadingUrl, OVERVIEW, type CompanyView, type Fact, type InsightKey, type JobDetail, type Topic } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { PayDetail } from './PayDetail';

const FACT_LABEL: Record<Fact['key'], string> = {
  size: 'Size', stage: 'Stage', employee_sentiment: 'Employee sentiment', customer_sentiment: 'Customer sentiment',
  interview_process: 'Interview process', benefits: 'Benefits', news: 'News', financial_health: 'Financial health', funding: 'Funding',
  layoffs: 'Layoffs', culture: 'Culture', turnover: 'Turnover', values: 'Values', career_growth: 'Career growth',
  work_life_balance: 'Work-life balance', leadership: 'Leadership', products: 'Products', customers: 'Customers & market', equity: 'Equity', bonus: 'Bonus',
};
// Only a match or a conflict with the post gets a badge; a fact the post does not mention gets none.
const BADGE: Partial<Record<Fact['vsPost'], readonly [string, string]>> = {
  confirmed: ['matches post', 'bg-hi-soft text-hi'],
  conflicting: ['conflicts with post', 'bg-mid-soft text-mid'],
};
// Topics research saved before Company insights never asked for.
const NEW_TOPICS: ReadonlySet<Topic> = new Set(['values', 'career_growth', 'work_life_balance', 'leadership', 'products', 'customers', 'equity', 'bonus']);

/** A source or evidence link reads as its host without `www.` and opens the URL that leads the entry; any description after it (research
 * stored before the server kept bare URLs) follows as text. An entry not led by an http(s) URL stays plain text. A host may break
 * anywhere; text breaks a word only when it cannot fit a line. So nothing runs past a 360 px panel. */
export const WebLink = ({ u }: { u: string }) => {
  const url = leadingUrl(u);
  let host: string | undefined;
  try { host = url && new URL(url).hostname.replace(/^www\./, ''); } catch { /* not a URL: plain text */ }
  if (!url || !host) return <span className="wrap-anywhere">{u}</span>;
  // The text after the URL, less the ">" or ")" that closes a "<" or "(" before it.
  const t = u.trimStart();
  const after = t.slice(t.indexOf(url) + url.length);
  const close = ({ '<': '>', '(': ')' } as Record<string, string | undefined>)[t[0]];
  const rest = close && after.startsWith(close) ? after.slice(1) : after;
  return (
    <span className="min-w-0">
      <a href={url} target="_blank" rel="noopener noreferrer" className="break-all text-primary underline">{host}</a>
      {rest.trim() && <span className="wrap-anywhere">{rest.trimEnd()}</span>}
    </span>
  );
};


/** A fact's "as of" and source links; nothing when it has no value. */
export const FactMeta = ({ f }: { f: Fact | null }) => f?.value != null ? <>{f.asOf && <span>as of {f.asOf}</span>}{f.sources.map((u) => <WebLink key={u} u={u} />)}</> : null;
/** The match or conflict badge of a fact; only the job's own research gets one. */
export const FactBadge = ({ f, own }: { f: Fact | null; own: boolean }) => {
  const badge = f && own && BADGE[f.vsPost];
  return badge ? <span className={cn('rounded-full px-[7px] py-px text-[11.5px]', badge[1])}>{badge[0]}</span> : null;
};

/** One topic: label, value, badge and sources. `empty` is what a null value reads (default "Nothing found"). */
function FactRow({ f, own, empty = 'Nothing found' }: { f: Fact; own: boolean; empty?: string }) {
  return (
    <div className="my-1.5 rounded-md border px-2.5 py-2">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="min-w-28 text-[12.5px] text-muted-foreground">{FACT_LABEL[f.key]}</span>
        {f.value == null ? <span className="flex-1 basis-64 text-muted-foreground italic">{empty}</span> : <span className="flex-1 basis-64 wrap-anywhere">{f.value}</span>}
        <FactBadge f={f} own={own} />
      </div>
      {f.value != null && (f.asOf || f.sources.length > 0) && <div className="mt-1 flex flex-wrap gap-x-2.5 text-xs text-muted-foreground"><FactMeta f={f} /></div>}
    </div>
  );
}

const capitalize = (t: string) => t[0].toUpperCase() + t.slice(1);
export const Italic = ({ children }: { children: string }) => <i className="text-muted-foreground italic">{children}</i>;

/** Research still running with nothing to show: a title and one skeleton line per row. */
export const InsightsSkeleton = () => (
  <>
    <div className="my-2 rounded-md bg-accent px-3 py-2.5">
      <h4 className="font-semibold">{OVERVIEW.title}</h4>
      <Skeleton className="mt-2 h-3 w-11/12" />
      <Skeleton className="mt-1.5 h-3 w-2/3" />
    </div>
    {INSIGHTS.map((i) => (
      <div key={i.key} data-testid="insight-skeleton" className="my-2">
        <b>{i.title}</b>
        <Skeleton className="mt-1 h-3 w-3/5" />
      </div>
    ))}
  </>
);

/** The overview box and the eight subsections. New research: each row's summary, "Nothing found" when it has none. Research from before
 * Company insights (no summaries): one banner, "Not researched yet" for what it never asked, the first old fact as an older row's summary. */
export function Insights({ d, r, onRerun }: { d: JobDetail; r: NonNullable<CompanyView['research']>; onRerun: () => void }) {
  const [open, setOpen] = useState<ReadonlySet<InsightKey>>(new Set());
  const [details, setDetails] = useState(false);
  const s = r.summaries;
  const allOpen = open.size === INSIGHTS.length;
  const toggle = (k: InsightKey) => setOpen((o) => { const n = new Set(o); if (!n.delete(k)) n.add(k); return n; });
  const found = (t: Topic) => r.facts.find((f) => f.key === t);
  const nothing = <Italic>Nothing found</Italic>;
  // The pay row's summary is the pay lookup's own; every other row's is the research's. Older research: what it never asked is not
  // researched, the rest reads as its first fact.
  const summary = (key: InsightKey, topics: readonly Topic[]) => {
    if (key === 'pay') {
      const pay = d.companyResearch?.pay;
      if (pay?.summary) return pay.summary;
      if (s && pay?.error) return <Italic>Could not be researched</Italic>;
      if (s) return pay ? nothing : <Italic>Not researched yet</Italic>;
    } else if (s) return s[key] || nothing;
    if (topics.every((t) => NEW_TOPICS.has(t))) return <Italic>Not researched yet</Italic>;
    const v = topics.map(found).find((f) => f?.value)?.value;
    return v ? <span className="line-clamp-2 wrap-anywhere">{v}</span> : key === 'pay' && d.companyResearch?.pay?.error ? <Italic>Could not be researched</Italic> : nothing;
  };
  // A topic with no fact: new research says nothing was found; older research says what it never asked and skips what it did.
  const row = (t: Topic) => {
    const f = found(t) ?? (s || NEW_TOPICS.has(t) ? { key: t, value: null, sources: [], vsPost: 'not_in_post' as const } : null);
    return f ? <FactRow key={t} f={f} own={r.own} empty={!s && NEW_TOPICS.has(t) ? 'Not researched yet' : undefined} /> : null;
  };
  const rows = (topics: readonly Topic[]) => topics.map(row);
  const based = capitalize([...INSIGHTS.filter((i) => i.key !== 'pay' && i.key !== 'other' && s?.[i.key]).map((i) => i.title.toLowerCase()), 'employee sentiment'].join(', '));
  return (
    <>
      {!s && (
        <div className="my-2 flex flex-wrap items-center gap-2 rounded-md bg-mid-soft px-3 py-2 text-[13px] text-mid">
          <span className="min-w-0 flex-1">Researched before Company insights: what it's like, company and products, career growth, work-life balance, leadership, values, {d.companyResearch?.pay ? '' : 'outside pay, '}equity and bonus were not researched.</span>
          <Button size="sm" variant="outline" onClick={onRerun}>Re-run research</Button>
        </div>
      )}
      <div className="my-2 rounded-md bg-accent px-3 py-2.5">
        <h4 className="font-semibold">{OVERVIEW.title}</h4>
        <p className="mt-1 wrap-anywhere">{s?.overview ?? <Italic>{s ? 'Nothing found' : 'Not researched yet'}</Italic>}</p>
        {s && (
          <p className="mt-1 text-xs text-muted-foreground">
            Based on: {based} ·{' '}
            <Button type="button" size="sm" variant="link" aria-expanded={details} className="h-auto p-0 text-xs" onClick={() => setDetails(!details)}>{details ? 'Hide details' : 'Details'}</Button>
          </p>
        )}
        {s && details && rows(OVERVIEW.topics)}
      </div>
      <div className="mt-2 text-right">
        <Button type="button" size="sm" variant="link" aria-label={allOpen ? 'Collapse all insights' : 'Expand all insights'} className="h-auto p-0 text-xs" onClick={() => setOpen(allOpen ? new Set() : new Set(INSIGHTS.map((i) => i.key)))}>{allOpen ? 'Collapse all' : 'Expand all'}</Button>
      </div>
      {INSIGHTS.map((i) => (
        <div key={i.key} className="border-b last:border-b-0">
          <button type="button" aria-expanded={open.has(i.key)} className="flex w-full items-start gap-2 py-2 text-left" onClick={() => toggle(i.key)}>
            <ChevronRight className={cn('mt-1 size-3.5 shrink-0 text-muted-foreground transition-transform', open.has(i.key) && 'rotate-90')} />
            <span className="min-w-0 flex-1">
              <b className="block">{i.title}</b>
              <span className={cn('wrap-anywhere', open.has(i.key) ? 'block' : 'line-clamp-2')}>{summary(i.key, i.topics)}</span>
            </span>
          </button>
          {open.has(i.key) && <div className="pb-2 pl-5">{i.key === 'pay' ? <PayDetail d={d} facts={{ equity: found('equity') ?? null, bonus: found('bonus') ?? null, benefits: row('benefits') }} pre={!s} own={r.own} onRerun={onRerun} /> : rows(i.topics)}</div>}
        </div>
      ))}
    </>
  );
}
