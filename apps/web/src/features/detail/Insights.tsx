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
// Only a match or a conflict with the post is marked; a fact the post does not mention gets no words.
const BADGE: Partial<Record<Fact['vsPost'], readonly [string, string]>> = {
  confirmed: ['Matches the post', 'text-hi'],
  conflicting: ['Conflicts with the post', 'text-mid'],
};
// Topics research saved before Company insights never asked for.
const NEW_TOPICS: ReadonlySet<Topic> = new Set(['values', 'career_growth', 'work_life_balance', 'leadership', 'products', 'customers', 'equity', 'bonus']);

/** The words after a source's leading URL, less the ">" or ")" that closes a "<" or "(" before it; nothing when there are none. */
export const afterUrl = (u: string, url: string) => {
  const t = u.trimStart();
  const after = t.slice(t.indexOf(url) + url.length);
  const close = ({ '<': '>', '(': ')' } as Record<string, string | undefined>)[t[0]];
  const rest = close && after.startsWith(close) ? after.slice(1) : after;
  return rest.trim() ? <span className="wrap-anywhere">{rest.trimEnd()}</span> : null;
};

/** A source or evidence link reads as its host without `www.` and opens the URL that leads the entry; any description after it (research
 * stored before the server kept bare URLs) follows as text. An entry not led by an http(s) URL stays plain text. A host may break
 * anywhere; text breaks a word only when it cannot fit a line. So nothing runs past a 360 px panel. */
export const WebLink = ({ u }: { u: string }) => {
  const url = leadingUrl(u);
  let host: string | undefined;
  try { host = url && new URL(url).hostname.replace(/^www\./, ''); } catch { /* not a URL: plain text */ }
  if (!url || !host) return <span className="wrap-anywhere">{u}</span>;
  return (
    <span className="min-w-0">
      <a href={url} target="_blank" rel="noopener noreferrer" className="break-all text-primary underline">{host}</a>
      {afterUrl(u, url)}
    </span>
  );
};


/** A fact's "as of" and source links; nothing when it has no value. */
export const FactMeta = ({ f }: { f: Fact | null }) => f?.value != null ? <>{f.asOf && <span>as of {f.asOf}</span>}{f.sources.map((u) => <WebLink key={u} u={u} />)}</> : null;
/** The match or conflict badge of a fact; only the job's own research gets one. */
export const FactBadge = ({ f, own }: { f: Fact | null; own: boolean }) => {
  const badge = f && own && BADGE[f.vsPost];
  return badge ? <span className={badge[1]}>{badge[0]}</span> : null;
};

/** One fact: label, match or conflict, value, date and sources. `empty` is what a null value reads (default "Nothing found"). */
function FactRow({ f, own, empty = 'Nothing found' }: { f: Fact; own: boolean; empty?: string }) {
  return (
    <div className="border-t py-2 first:border-t-0">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <b className="font-semibold">{FACT_LABEL[f.key]}</b>
        <FactBadge f={f} own={own} />
      </div>
      <p className="mt-0.5 wrap-anywhere">{f.value ?? <Italic>{empty}</Italic>}</p>
      {f.value != null && (f.asOf || f.sources.length > 0) && <div className="mt-0.5 flex flex-wrap gap-x-2.5 text-xs text-muted-foreground"><FactMeta f={f} /></div>}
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

/** The overview, the pay comparison and the topics. New research: each topic's summary, "Nothing found" when it has none. Research from
 * before Company insights (no summaries): one banner, "Not researched yet" for what it never asked, the first old fact as a summary. */
export function Insights({ d, r, onRerun }: { /** The job whose pay is compared; none on a company's page. */ d?: JobDetail; r: NonNullable<CompanyView['research']>; onRerun?: () => void }) {
  const [open, setOpen] = useState<ReadonlySet<InsightKey>>(new Set());
  const [details, setDetails] = useState(false);
  const s = r.summaries;
  const topics = [...INSIGHTS.filter((i) => i.key !== 'pay'), ...(d ? [] : INSIGHTS.filter((i) => i.key === 'pay'))];
  const allOpen = open.size === topics.length;
  const toggle = (k: InsightKey) => setOpen((o) => { const n = new Set(o); if (!n.delete(k)) n.add(k); return n; });
  const found = (t: Topic) => r.facts.find((f) => f.key === t);
  const nothing = <Italic>Nothing found</Italic>;
  // Older research: what it never asked is not researched, the rest reads as its first fact.
  const summary = (key: InsightKey, list: readonly Topic[]) => {
    if (s && key !== 'pay') return s[key] || nothing;
    if (!s && list.every((t) => NEW_TOPICS.has(t))) return <Italic>Not researched yet</Italic>;
    const v = list.map(found).find((f) => f?.value)?.value;
    return v ? <span className="line-clamp-2 wrap-anywhere">{v}</span> : nothing;
  };
  // A topic with no fact: new research says nothing was found; older research says what it never asked and skips what it did.
  const row = (t: Topic) => {
    const f = found(t) ?? (s || NEW_TOPICS.has(t) ? { key: t, value: null, sources: [], vsPost: 'not_in_post' as const } : null);
    return f ? <FactRow key={t} f={f} own={r.own} empty={!s && NEW_TOPICS.has(t) ? 'Not researched yet' : undefined} /> : null;
  };
  const rows = (list: readonly Topic[]) => list.map(row);
  const conflicts = (list: readonly Topic[]) => (r.own ? list.filter((t) => found(t)?.value != null && found(t)?.vsPost === 'conflicting').length : 0);
  const based = capitalize([...topics.filter((i) => i.key !== 'other' && i.key !== 'pay' && s?.[i.key as Exclude<InsightKey, 'pay'>]).map((i) => i.title.toLowerCase()), 'employee sentiment'].join(', '));
  return (
    <>
      {!s && (
        <div className="flex flex-wrap items-center gap-2 rounded-md bg-mid-soft px-3 py-2 text-mid">
          <span className="min-w-0 flex-1">Researched before Company insights: what it's like, company and products, career growth, work-life balance, leadership, values, {!d || d.companyResearch?.pay ? '' : 'outside pay, '}equity and bonus were not researched.</span>
          {onRerun && <Button variant="outline" className="h-9 bg-background text-foreground max-[840px]:h-11" onClick={onRerun}>Re-run research</Button>}
        </div>
      )}
      <div>
        <p className="max-w-[66ch] text-base wrap-anywhere">{s?.overview ?? <Italic>{s ? 'Nothing found' : 'Not researched yet'}</Italic>}</p>
        {s && (
          <p className="mt-1 text-xs text-muted-foreground">
            Based on: {based} ·{' '}
            <Button type="button" size="sm" variant="link" aria-expanded={details} className="h-auto p-0 text-xs underline compact:relative compact:after:absolute compact:after:-inset-x-1 compact:after:-inset-y-3.5" onClick={() => setDetails(!details)}>{details ? 'Hide details' : 'Details'}</Button>
          </p>
        )}
        {s && details && rows(OVERVIEW.topics)}
      </div>
      {d && <PayDetail d={d} facts={{ equity: found('equity') ?? null, bonus: found('bonus') ?? null, benefits: row('benefits') }} pre={!s} own={r.own} onRerun={onRerun ?? (() => undefined)} />}
      <section aria-label={OVERVIEW.title}>
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="flex-1 text-sm font-semibold">{OVERVIEW.title}</h3>
          <Button type="button" variant="link" className="h-9 p-0 underline compact:h-11" onClick={() => setOpen(allOpen ? new Set() : new Set(topics.map((i) => i.key)))}>{allOpen ? 'Close all' : 'Open all'}</Button>
        </div>
        {topics.map((i) => {
          const n = conflicts(i.topics);
          return (
            <div key={i.key} className="border-b last:border-b-0">
              <button type="button" aria-expanded={open.has(i.key)} className="flex min-h-11 w-full items-start gap-2 rounded-md py-2 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50" onClick={() => toggle(i.key)}>
                <ChevronRight aria-hidden className={cn('mt-0.5 size-4 shrink-0 text-muted-foreground', open.has(i.key) && 'rotate-90')} />
                <span className="min-w-0 flex-1">
                  <b className="block">{i.title}</b>
                  {n > 0 && <span className="block text-mid">{n === 1 ? '1 conflict with the post' : `${n} conflicts with the post`}</span>}
                  <span className={cn('wrap-anywhere', open.has(i.key) ? 'block' : 'line-clamp-2')}>{summary(i.key, i.topics)}</span>
                </span>
              </button>
              {open.has(i.key) && <div className="pb-2 pl-6">{rows(i.topics)}</div>}
            </div>
          );
        })}
      </section>
    </>
  );
}
