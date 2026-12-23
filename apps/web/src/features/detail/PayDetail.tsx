import type { ReactNode } from 'react';
import { copy, ErrorKind, leadingUrl, PAY_TIMEOUT_MS, errorMessage, type Fact, type JobDetail, type PayFigure } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { afterUrl, FactBadge, FactMeta, Italic } from './Insights';

const STEP = 50_000;
const money = (n: number) => `$${n.toLocaleString('en-US')}`;
/** An axis label: $450K, $1M, $1.5M. */
export const axisLabel = (n: number) => (n >= 1_000_000 ? `$${n / 1_000_000}M` : n === 0 ? '$0' : `$${n / 1000}K`);
const MAX_LABELS = 5;

type Plotted = PayFigure & { low: number; high: number };
const plotted = (f: PayFigure): f is Plotted => f.low != null && f.high != null;
const source = (f: PayFigure) => f.source ?? 'Outside source';

/** One source's line: its name and what it is about on the left, its figure on the right, its bar under both. */
const Track = ({ label, sub, figure, children }: { label: ReactNode; sub?: ReactNode; figure: ReactNode; children?: ReactNode }) => (
  <div data-testid="pay-row" className="py-1.5 wrap-anywhere">
    <div className="flex flex-wrap items-baseline gap-x-3">
      <div className="min-w-0 flex-1 basis-40">
        {label}
        {sub && <div className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">{sub}</div>}
      </div>
      <span className="min-w-0 tabular-nums">{figure}</span>
    </div>
    <div className="relative mt-1 h-3 rounded-sm bg-muted" aria-hidden>{children}</div>
  </div>
);
const Name = ({ f }: { f: PayFigure }) => {
  const url = f.url ? leadingUrl(f.url) : null;
  const name = <b className="font-semibold">{source(f)}</b>;
  if (!url) return f.url ? <>{name} <span className="wrap-anywhere">{f.url}</span></> : name;
  return <><a href={url} target="_blank" rel="noopener noreferrer" className="underline">{name}</a>{afterUrl(f.url!, url)}</>;
};

/** The post's band and every outside figure, each on its own track of one axis and never merged into one number. A figure with no numbers
 * has a track with no bar. The axis ticks are the scale, not data; the post bar's place comes from the post's band and that scale alone.
 * `salary`: the post's own words for its pay; `checked`: the month the figures were looked up, for one with no date of its own. */
export function PayDiagram({ post, figures, salary, saved, checked }: { post: { low: number; high: number } | null; figures: PayFigure[]; salary?: string | null; saved?: string; checked?: string }) {
  const shown = figures.filter(plotted);
  const nums = [...(post ? [post.low, post.high] : []), ...shown.flatMap((f) => [f.low, f.high])];
  const min = nums.length ? Math.floor(Math.min(...nums) / STEP) * STEP : 0;
  const max = nums.length ? Math.max(Math.ceil(Math.max(...nums) / STEP) * STEP, min + STEP) : 0;
  const pct = (n: number) => ((n - min) / (max - min)) * 100;
  // ponytail: a tick every 50K and labels thinned below (measured: no overlaps over 702 spans of $0-3M at 360 px). Upgrade path: widen the step if the ticks themselves crowd.
  const ticks = nums.length ? Array.from({ length: (max - min) / STEP + 1 }, (_, i) => min + i * STEP) : [];
  // Labels thin to what fits a phone: every k-th tick and the last, a multiple less than one label step (k ticks) before the last is dropped, the last stays. The ticks all stay.
  const k = Math.ceil((ticks.length - 1) / (MAX_LABELS - 1)) || 1;
  const labelled = new Set(ticks.map((_, i) => i).filter((i) => i % k === 0 && (i === ticks.length - 1 || ticks.length - 1 - i >= k)).concat(ticks.length - 1));
  return (
    <div data-testid="pay-diagram" className="my-2">
      <Track label={<b className="font-semibold">This post</b>} sub={saved}
        figure={salary ?? (post ? (post.low === post.high ? money(post.low) : `${money(post.low)}-${money(post.high)}`) : <Italic>{copy.notListed}</Italic>)}>
        {post && (post.low === post.high
          ? <div data-testid="post-bar" className="absolute top-0 size-3 -translate-x-1/2 rounded-full border-[3px] border-primary bg-primary" style={{ left: `${pct(post.low)}%` }} />
          : <div data-testid="post-bar" className="absolute top-0 h-3 rounded-sm bg-primary" style={{ left: `${pct(post.low)}%`, width: `${pct(post.high) - pct(post.low)}%` }} />)}
      </Track>
      {figures.map((f, i) => (
        <Track key={i} label={<Name f={f} />} figure={f.figure}
          sub={<>{f.title && <span>{f.title}</span>}<span>{f.asOf ? `as of ${f.asOf}` : checked && `checked ${checked}`}</span></>}>
          {plotted(f) && (f.low === f.high
            ? <div data-testid="fig-marker" className="absolute top-0 size-3 -translate-x-1/2 rounded-full border-[3px] border-foreground bg-background" style={{ left: `${pct(f.low)}%` }} />
            : <div data-testid="fig-range" className="absolute top-0 h-3 rounded-sm border-2 border-mid" style={{ left: `${pct(f.low)}%`, width: `${pct(f.high) - pct(f.low)}%` }} />)}
        </Track>
      ))}
      {ticks.length > 0 && (
        <div data-testid="pay-axis" className="relative mt-0.5 h-4 text-xs text-muted-foreground tabular-nums" aria-hidden>
          {ticks.map((t, i) => labelled.has(i) && <span key={t} className="absolute" style={{ left: `${pct(t)}%`, transform: i === 0 ? undefined : i === ticks.length - 1 ? 'translateX(-100%)' : 'translateX(-50%)' }}>{axisLabel(t)}</span>)}
        </div>
      )}
      {shown.length > 0 && <p className="mt-1 text-xs text-muted-foreground">Not combined into one number.</p>}
    </div>
  );
}

// Whole words: "FSA/HSA options" or "Adoption reimbursement" is not equity. Option terms, grants and plans are.
const EQUITY = /\b(equity|stock|rsus?)\b|\boption (terms|grants?|plans?)\b/i;
const BONUS = /\bbonus(es)?\b/i;
/** "Dec 2026" of an ISO instant. */
const monthYear = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });

/** "Dec 3" of an ISO instant. */
const monthDay = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

/** What the research found outside the post about equity or bonus (`fact` null: the topic was never researched). `pre`: the research is
 * from before Company insights, so a missing value was never asked for. */
const Outside = ({ label, fact, pre, own }: { label: string; fact: Fact | null; pre: boolean; own: boolean }) => (
  <div data-testid={`outside-${label.toLowerCase()}`} className="mt-1 wrap-anywhere">
    {label}: {fact?.value ?? <Italic>{pre ? 'Not researched yet' : 'Nothing found'}</Italic>} <FactBadge f={fact} own={own} />
    <div className="flex flex-wrap gap-x-2.5 text-xs text-muted-foreground empty:hidden"><FactMeta f={fact} /></div>
  </div>
);

/** Pay compared with its sentence and every source, then bonus and equity in the post and elsewhere, then other benefits. `facts` are the
 * research's Equity and Bonus facts (null: none) and its Benefits row; `pre`: research from before Company insights. */
export function PayDetail({ d, facts, pre, own, onRerun }: { d: JobDetail; facts: { equity: Fact | null; bonus: Fact | null; benefits: ReactNode }; pre: boolean; own: boolean; onRerun: () => void }) {
  const pay = d.companyResearch?.pay ?? null;
  const perks = d.parse?.benefits ?? [];
  const extra = perks.filter((p) => EQUITY.test(p) || BONUS.test(p));
  const other = perks.filter((p) => !extra.includes(p));
  const rerun = <Button variant="outline" className="h-9 bg-background text-foreground max-[839px]:h-11" onClick={onRerun}>Re-run research</Button>;
  // An unrecognised kind reads as the app's generic failure.
  const kind = ErrorKind.safeParse(pay?.error);
  const listed = d.salary != null && d.salary !== copy.notListed;
  return (
    <section aria-label="Pay compared">
      <h3 className="text-sm font-semibold">Pay compared</h3>
      {pay?.summary && <p className="mt-1 wrap-anywhere">{pay.summary}</p>}
      {pay?.title && pay.title.trim().toLowerCase() !== (d.title ?? '').trim().toLowerCase() && (
        <div className="mt-1 flex flex-wrap items-center gap-2 text-muted-foreground"><span className="wrap-anywhere">Researched for {pay.title}</span>{rerun}</div>
      )}
      <PayDiagram post={d.postRange} figures={pay?.figures ?? []} salary={listed ? d.salary : null}
        saved={listed && d.timeline[0] ? `saved with the post · ${monthDay(d.timeline[0].at)}` : undefined} checked={pay ? monthYear(pay.checkedAt) : undefined} />
      {pay === null && <p className="my-2">Outside pay: <Italic>Not researched yet</Italic></p>}
      {pay && pay.error == null && !pay.figures.length && <p className="my-2">Outside pay: <Italic>Nothing found</Italic></p>}
      {pay?.error != null && (
        <div className="my-2 flex flex-wrap items-center gap-2 rounded-md bg-mid-soft px-3 py-2 text-mid">
          <span className="min-w-0 flex-1">Outside pay could not be researched: {errorMessage(kind.success ? kind.data : 'unknown', { minutes: PAY_TIMEOUT_MS / 60_000 }).replace(/\.+$/, '')}.</span>
          {rerun}
        </div>
      )}
      <p className="mt-3 wrap-anywhere">
        {extra.length ? <><b>Bonus and equity in the post:</b> {extra.join(', ')}</> : <span className="text-muted-foreground">The post says nothing about bonus or equity.</span>}
      </p>
      <div className="mt-2">
        <b>Bonus and equity elsewhere:</b>
        <Outside label="Equity" fact={facts.equity} pre={pre} own={own} />
        <Outside label="Bonus" fact={facts.bonus} pre={pre} own={own} />
      </div>
      {!!other.length && <p className="mt-2 wrap-anywhere"><b>Other benefits:</b> {other.join(', ')}</p>}
      {facts.benefits}
    </section>
  );
}
