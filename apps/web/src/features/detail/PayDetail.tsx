import type { ReactNode } from 'react';
import { copy, ErrorKind, PAY_TIMEOUT_MS, errorMessage, type Fact, type JobDetail, type PayFigure } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { FactBadge, FactMeta, Italic, WebLink } from './Insights';

const STEP = 50_000;
const money = (n: number) => `$${n.toLocaleString('en-US')}`;
/** An axis label: $450K, $1M, $1.5M. */
export const axisLabel = (n: number) => (n >= 1_000_000 ? `$${n / 1_000_000}M` : n === 0 ? '$0' : `$${n / 1000}K`);
const MAX_LABELS = 5;
const FROM_POST = <span className="rounded-full bg-accent px-[7px] py-px text-[11.5px] text-primary">from the post</span>;

type Plotted = PayFigure & { low: number; high: number };
const plotted = (f: PayFigure): f is Plotted => f.low != null && f.high != null;
const source = (f: PayFigure) => f.source ?? 'Outside source';

const Track = ({ label, children }: { label: ReactNode; children: ReactNode }) => (
  <div className="mb-1.5">
    <div className="text-xs text-muted-foreground wrap-anywhere">{label}</div>
    <div className="relative h-3.5 rounded-sm bg-muted" aria-hidden>{children}</div>
  </div>
);
const Swatch = ({ className }: { className: string }) => <i className={`mr-1 inline-block ${className}`} />;

/** The post's band and every outside figure that has numbers, each on its own track of one axis and never merged into one number. The
 * axis ticks are the scale, not data; the post bar's place comes from the post's band and that scale alone. `listed`: the post states pay. */
export function PayDiagram({ post, figures, listed = false, checked }: { post: { low: number; high: number } | null; figures: PayFigure[]; listed?: boolean; checked?: string }) {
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
    <div data-testid="pay-diagram" className="my-2 rounded-md border px-2.5 py-2">
      {post && (
        <Track label={<><b className="font-semibold text-foreground">This post</b> {post.low === post.high ? money(post.low) : `${money(post.low)}-${money(post.high)}`}</>}>
          {post.low === post.high
            ? <div data-testid="post-bar" className="absolute top-px size-3 -translate-x-1/2 rounded-full border-[3px] border-primary bg-primary" style={{ left: `${pct(post.low)}%` }} />
            : <div data-testid="post-bar" className="absolute top-0.5 h-2.5 rounded-sm bg-primary" style={{ left: `${pct(post.low)}%`, width: `${pct(post.high) - pct(post.low)}%` }} />}
        </Track>
      )}
      {shown.map((f, i) => (
        <Track key={i} label={<><b className="font-semibold text-foreground">{source(f)}</b> {f.figure}</>}>
          {f.low === f.high
            ? <div data-testid="fig-marker" className="absolute top-px size-3 -translate-x-1/2 rounded-full border-[3px] border-foreground bg-background" style={{ left: `${pct(f.low)}%` }} />
            : <div data-testid="fig-range" className="absolute top-0.5 h-2.5 rounded-sm border-2 border-mid" style={{ left: `${pct(f.low)}%`, width: `${pct(f.high) - pct(f.low)}%` }} />}
        </Track>
      ))}
      {ticks.length > 0 && (
        <div data-testid="pay-axis" className="relative mt-0.5 h-3.5 text-[11px] text-muted-foreground" aria-hidden>
          {ticks.map((t, i) => labelled.has(i) && <span key={t} className="absolute" style={{ left: `${pct(t)}%`, transform: i === 0 ? undefined : i === ticks.length - 1 ? 'translateX(-100%)' : 'translateX(-50%)' }}>{axisLabel(t)}</span>)}
        </div>
      )}
      <div className="mt-1.5 flex flex-wrap gap-x-3.5 gap-y-0.5 text-xs text-muted-foreground">
        {post ? post.low === post.high ? <span><Swatch className="size-2 rounded-full bg-primary" />This post</span> : <span><Swatch className="h-2 w-3 rounded-sm bg-primary" />Post range</span> : <span>This post: <i>{listed ? 'no numbers to plot' : 'not listed'}</i></span>}
        {shown.some((f) => f.low !== f.high) && <span><Swatch className="h-2 w-3 rounded-sm border-2 border-mid" />Outside range</span>}
        {shown.some((f) => f.low === f.high) && <span><Swatch className="size-2 rounded-full border-2 border-foreground" />Outside single figure</span>}
      </div>
      {shown.length > 0 && <p className="mt-1 text-xs text-muted-foreground wrap-anywhere">Not combined into one number.{shown.map((f) => ` ${source(f)} ${f.asOf ? `as of ${f.asOf}` : `checked ${checked}`}.`)}</p>}
    </div>
  );
}

/** A labelled box like a fact row; `tag` marks where it came from. */
const Row = ({ label, tag, badge, children, meta }: { label: string; tag?: boolean; badge?: ReactNode; children: ReactNode; meta?: ReactNode }) => (
  <div className="my-1.5 rounded-md border px-2.5 py-2">
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
      <span className="min-w-28 text-[12.5px] text-muted-foreground wrap-anywhere">{label}</span>
      <span className="flex-1 basis-64 wrap-anywhere">{children}</span>
      {tag && FROM_POST}
      {badge}
    </div>
    {meta && <div className="mt-1 flex flex-wrap gap-x-2.5 text-xs text-muted-foreground empty:hidden">{meta}</div>}
  </div>
);

// Whole words: "FSA/HSA options" or "Adoption reimbursement" is not equity. Option terms, grants and plans are.
const EQUITY = /\b(equity|stock|rsus?)\b|\boption (terms|grants?|plans?)\b/i;
const BONUS = /\bbonus(es)?\b/i;
/** "Dec 2026" of an ISO instant. */
const monthYear = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });

/** "Dec 3" of an ISO instant. */
const monthDay = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

/** One Equity or Bonus row: the post's matching perks, then the research's figure (`fact` null: the topic was never researched). `pre`: the
 * research is from before Company insights, so a missing value was never asked for. */
const KindRow = ({ label, perks, fact, pre, own }: { label: string; perks: string[]; fact: Fact | null; pre: boolean; own: boolean }) => (
  <Row label={label} badge={<FactBadge f={fact} own={own} />} meta={<FactMeta f={fact} />}>
    {perks.map((p) => <div key={p}>{p} {FROM_POST}</div>)}
    <div>Outside figure: {fact?.value ?? <Italic>{pre ? 'Not researched yet' : 'Nothing found'}</Italic>}</div>
  </Row>
);

/** The pay row's detail: the diagram, the pay sources, then equity, bonus, benefits and the post's other perks. `facts` are the research's
 * Equity and Bonus facts (null: none) and its Benefits row as the section built it; `pre`: research from before Company insights. */
export function PayDetail({ d, facts, pre, own, onRerun }: { d: JobDetail; facts: { equity: Fact | null; bonus: Fact | null; benefits: ReactNode }; pre: boolean; own: boolean; onRerun: () => void }) {
  const pay = d.companyResearch?.pay ?? null;
  const perks = d.parse?.benefits ?? [];
  // A perk is equity, else bonus, else other: the first match decides.
  const equity = perks.filter((p) => EQUITY.test(p));
  const bonus = perks.filter((p) => !EQUITY.test(p) && BONUS.test(p));
  const other = perks.filter((p) => !EQUITY.test(p) && !BONUS.test(p));
  const rerun = <Button size="sm" variant="outline" onClick={onRerun}>Re-run research</Button>;
  // An unrecognised kind reads as the app's generic failure.
  const kind = ErrorKind.safeParse(pay?.error);
  return (
    <>
      {pay?.title && pay.title.trim().toLowerCase() !== (d.title ?? '').trim().toLowerCase() && (
        <div className="my-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground"><span className="wrap-anywhere">Researched for {pay.title}</span>{rerun}</div>
      )}
      <PayDiagram post={d.postRange} figures={pay?.figures ?? []} listed={d.salary != null && d.salary !== copy.notListed} checked={pay ? monthYear(pay.checkedAt) : undefined} />
      <h5 className="mt-2 text-xs font-semibold text-muted-foreground">Pay sources</h5>
      <Row label="This post" tag meta={d.salary != null && d.salary !== copy.notListed && d.timeline[0] ? `saved with the post · ${monthDay(d.timeline[0].at)}` : undefined}>{d.salary ?? <Italic>{copy.notListed}</Italic>}</Row>
      {pay === null && <Row label="Outside pay"><Italic>Not researched yet</Italic></Row>}
      {pay?.error != null && (
        <div className="my-1.5 flex flex-wrap items-center gap-2 rounded-md bg-lo-soft px-2.5 py-2 text-[13px] text-lo">
          <span className="min-w-0 flex-1">Outside pay could not be researched: {errorMessage(kind.success ? kind.data : 'unknown', { minutes: PAY_TIMEOUT_MS / 60_000 }).replace(/\.+$/, '')}.</span>
          {rerun}
        </div>
      )}
      {pay?.figures.map((f, i) => (
        <Row key={i} label={source(f)} meta={<>
          {f.asOf ? `as of ${f.asOf}` : `checked ${monthYear(pay.checkedAt)}`}
          {f.url && <WebLink u={f.url} />}
        </>}>
          {f.title && <div className="text-xs text-muted-foreground">{f.title}</div>}
          {f.figure}
        </Row>
      ))}
      <KindRow label="Equity" perks={equity} fact={facts.equity} pre={pre} own={own} />
      <KindRow label="Bonus" perks={bonus} fact={facts.bonus} pre={pre} own={own} />
      {facts.benefits}
      {other.map((p) => <Row key={p} label="Perk" tag>{p}</Row>)}
    </>
  );
}
