import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { columnLabel, statusLabel } from '@/features/shared/MetaLine';
import { tier } from '@/features/shared/ScoreTile';
import { BREAKDOWN_KEYS, copy, leadingUrl, RESEARCH_TTL_DAYS, TOPIC_GROUPS, type Client, type CompanyView, type Fact, type JobDetail, type JobRef, type ScoreOutput } from '@jh/shared';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { usePatchJob, useRun } from '@/api/hooks';
import { jobInSentence, shortDate } from '@/lib/format';
import { cn } from '@/lib/utils';

export const SECTIONS = ['why', 'rounds', 'jd', 'company', 'timeline', 'notes'] as const;
export type SectionKey = (typeof SECTIONS)[number];

export function Section({ title, summary, closed, onToggle, children }: { title: string; summary?: string; closed: boolean; onToggle: () => void; children: React.ReactNode }) {
  return (
    <Collapsible open={!closed} onOpenChange={onToggle} className="border-b">
      <CollapsibleTrigger className="group flex w-full cursor-pointer items-center gap-2 pt-3.5 pb-2.5 text-sm font-semibold">
        <ChevronRight className="size-3.5 text-muted-foreground transition-transform group-data-[state=open]:rotate-90" />
        <span data-testid="section-title" className="shrink-0">{title}</span>
        <span title={summary} className="ml-auto min-w-0 truncate text-xs font-normal text-muted-foreground">{summary}</span>
      </CollapsibleTrigger>
      <CollapsibleContent className="pb-4">{children}</CollapsibleContent>
    </Collapsible>
  );
}

// An empty list shows no heading: a bare "Gaps" reads as gaps left out.
const List = ({ title, items }: { title: string; items: string[] }) => !!items.length && (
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
const FACT_LABEL: Record<Fact['key'], string> = {
  size: 'Size', stage: 'Stage', employee_sentiment: 'Employee sentiment', customer_sentiment: 'Customer sentiment',
  interview_process: 'Interview process', benefits: 'Benefits', news: 'News', financial_health: 'Financial health', funding: 'Funding',
  layoffs: 'Layoffs', culture: 'Culture', turnover: 'Turnover',
};
// Only a match or a conflict with the post gets a badge; a fact the post does not mention gets none.
const BADGE: Partial<Record<Fact['vsPost'], readonly [string, string]>> = {
  confirmed: ['matches post', 'bg-hi-soft text-hi'],
  conflicting: ['conflicts with post', 'bg-mid-soft text-mid'],
};
const SURE: Record<NonNullable<Client['sure']>, string> = { high: 'Very likely', medium: 'Likely', low: 'Unsure' };
const sureOf = (c: Client) => (c.how === 'post' ? 'Named in the post' : c.how === 'user' ? 'You set it' : c.sure && SURE[c.sure]);
const KIND: Partial<Record<NonNullable<NonNullable<JobDetail['parse']>['postedBy']>[number]['kind'], string>> = { aggregator: 'aggregator', agency: 'agency', recruiter: 'recruiter' };
const SITES: Record<string, string> = {
  'linkedin.com': 'LinkedIn', 'indeed.com': 'Indeed', 'glassdoor.com': 'Glassdoor', 'dice.com': 'Dice', 'wellfound.com': 'Wellfound',
  'ziprecruiter.com': 'ZipRecruiter', 'theladders.com': 'Ladders',
};
/** The job site's name for the chain: a known site (its host or any subdomain) by brand, else the host without `www.`. */
export function siteName(url: string): string {
  let host: string;
  try { host = new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
  const known = Object.keys(SITES).find((k) => host === k || host.endsWith(`.${k}`));
  return known ? SITES[known] : host;
}
/** A source or evidence link reads as its host without `www.` and opens the URL that leads the entry; any description after it (research
 * stored before the server kept bare URLs) follows as text. An entry not led by an http(s) URL stays plain text. A host may break
 * anywhere; text breaks a word only when it cannot fit a line. So nothing runs past a 360 px panel. */
const WebLink = ({ u }: { u: string }) => {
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

/** Text cut to 3 lines, with More / Less only when it runs longer (measured). Research stored before the server cut why ran to 1,869
 * characters. */
function Clamp({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const [over, setOver] = useState(false);
  const ref = useRef<HTMLParagraphElement>(null);
  // Measured while cut, and again whenever the paragraph's size changes (a narrower panel can make a short text overflow).
  useLayoutEffect(() => {
    const p = ref.current;
    if (!p || open) return;
    const measure = () => setOver(p.scrollHeight > p.clientHeight + 1);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(p);
    return () => ro.disconnect();
  }, [text, open]);
  return (
    <>
      <p ref={ref} className={cn('wrap-anywhere', !open && 'line-clamp-3')}>{text}</p>
      {over && <Button type="button" size="sm" variant="link" aria-expanded={open} className="h-auto p-0 text-xs" onClick={() => setOpen(!open)}>{open ? 'Less' : 'More'}</Button>}
    </>
  );
}

function FactRow({ f, own }: { f: Fact; own: boolean }) {
  const badge = own && BADGE[f.vsPost];
  return (
    <div className="my-1.5 rounded-md border px-2.5 py-2">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="min-w-28 text-[12.5px] text-muted-foreground">{FACT_LABEL[f.key]}</span>
        {f.value == null ? <span className="flex-1 basis-64 text-muted-foreground italic">Nothing found</span> : <span className="flex-1 basis-64">{f.value}</span>}
        {badge && <span className={cn('rounded-full px-[7px] py-px text-[11.5px]', badge[1])}>{badge[0]}</span>}
      </div>
      {f.value != null && (f.asOf || f.sources.length > 0) && (
        <div className="mt-1 flex flex-wrap gap-x-2.5 text-xs text-muted-foreground">
          {f.asOf && <span>as of {f.asOf}</span>}
          {f.sources.map((u) => <WebLink key={u} u={u} />)}
        </div>
      )}
    </div>
  );
}

// Grouped by topic. New research lists every topic ("Nothing found" when empty); old research only the topics it has.
function Facts({ r }: { r: NonNullable<CompanyView['research']> }) {
  return TOPIC_GROUPS.map((g) => {
    const rows = g.topics.flatMap((key): Fact[] => {
      const f = r.facts.find((x) => x.key === key);
      return f ? [f] : r.old ? [] : [{ key, value: null, sources: [], vsPost: 'not_in_post' }];
    });
    return rows.length > 0 && (
      <div key={g.name}>
        <div data-testid="group" className="mt-3 mb-1 text-xs tracking-wide text-muted-foreground uppercase">{g.name}</div>
        {rows.map((f) => <FactRow key={f.key} f={f} own={r.own} />)}
      </div>
    );
  });
}

/** The section's summary: the company's name when known, then when it was researched. */
export const companySummary = ({ companyResearch: c }: JobDetail) => {
  if (c?.searchedAt) return 'client not named';
  const name = c?.client?.name ?? c?.research?.name;
  const when = c?.research ? `researched ${shortDate(c.research.researchedAt)}` : 'not researched';
  return name ? `${name} · ${when}` : when;
};

/** "I know the client" and "Not the client? Set it": a name box that researches the typed company. The server's 400 shows under it. */
export function KnowClient({ id, label, link = false }: { id: number; label: string; link?: boolean }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const run = useRun({ silent: true });
  const opener = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  // Closing (Save, Cancel, Escape) gives focus back to the button that opened the box, which mounts again on close.
  useEffect(() => {
    if (!open && refocus.current) opener.current?.focus();
    refocus.current = false;
  }, [open]);
  if (!open) return <Button ref={opener} size="sm" variant={link ? 'link' : 'outline'} className={cn(link && 'h-auto p-0 text-xs')} onClick={() => setOpen(true)}>{label}</Button>;
  const close = () => { refocus.current = true; setOpen(false); setName(''); run.reset(); };
  const ready = !!name.trim() && !run.isPending;
  return (
    // A form, so Enter in the box saves; Escape anywhere in it cancels the box only (data-own-escape: the panel leaves that Escape alone).
    <form
      data-own-escape
      className="mt-2 grid w-full gap-1.5"
      onSubmit={(e) => { e.preventDefault(); if (ready) run.mutate({ id, kind: 'research', client: name }, { onSuccess: close }); }}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } }}
    >
      <div className="flex flex-wrap gap-1.5">
        <Input aria-label="Client company name" placeholder="Client company name" maxLength={120} autoFocus value={name} className="w-auto min-w-0 flex-1 basis-48" onChange={(e) => setName(e.target.value)} />
        <Button type="submit" size="sm" disabled={!ready}>Save</Button>
        <Button type="button" size="sm" variant="ghost" onClick={close}>Cancel</Button>
      </div>
      {run.error && <p role="alert" className="text-xs text-lo">{run.error.message}</p>}
    </form>
  );
}

// The research step's own running text (ui-spec States) over skeleton lines: "Researching Turing… this takes about a minute." or "Looking
// for the client Ladders is hiring for…". The Progress block shows the step too (accepted duplication). A waiting run is not on its
// step: it shows its wait instead.
export function Loading({ progress: { label, waiting, phase } }: { progress: NonNullable<JobDetail['progress']> }) {
  return (
    <>
      <p className="break-words text-muted-foreground">{waiting ?? (phase === 'researching' ? `${label}… this takes about a minute.` : `${label}…`)}</p>
      {[70, 90, 55].map((w) => <Skeleton key={w} data-testid="skeleton" className="my-2 h-3" style={{ width: `${w}%` }} />)}
    </>
  );
}

// Another job named as this one is (same company and title) reads as this job: its column, as its card names it, or that it is archived
// tells them apart.
const otherJob = (o: JobRef, d: JobDetail) => {
  const name = `${jobInSentence(o)} · ${o.title}`;
  return name === `${jobInSentence(d)} · ${d.title}` ? `${name}, ${o.archived ? 'archived' : `in ${columnLabel(o.status)}`}` : name;
};

function Chain({ d, client }: { d: JobDetail; client: Client }) {
  // A parse from before the chain has no posters; the server names the one the client search found (via).
  const posters = d.parse?.postedBy ?? d.via.map((name) => ({ name, kind: 'other' as const }));
  const site = siteName(d.url); // '' for a hand job with no link: no site chip
  // "Ladders → Ladders (aggregator)" says one thing twice: the site chip goes when it is the first poster. No posters (an old parse has
  // none): no arrows, only how a searched client was found.
  const chips = !posters.length ? [] : [
    ...(!site || site.toLowerCase() === posters[0]?.name.toLowerCase() ? [] : [site]),
    ...posters.map((p) => (KIND[p.kind] ? `${p.name} (${KIND[p.kind]})` : p.name)), client.name,
  ];
  const sure = sureOf(client);
  return (
    <div data-testid="chain" className="my-2 rounded-md bg-muted px-3 py-2 text-[13px]">
      {!!chips.length && <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
        {chips.map((c, i) => (
          // Each arrow stays with the chip after it, so a wrapped chain never ends a line on an arrow. A screen reader hears "to" instead
          // of the arrow. A long unbreakable name wraps inside its chip.
          <span key={i} className="inline-flex max-w-full items-center gap-x-1.5">
            {i > 0 && <><span className="sr-only"> to </span><span className="text-muted-foreground" aria-hidden>→</span></>}
            <span data-testid="chip" className={cn('min-w-0 rounded-full border bg-background px-2 py-px break-words', i === chips.length - 1 && 'border-primary font-semibold text-primary')}>{c}</span>
          </span>
        ))}
      </div>}
      <div className={cn(!!chips.length && 'mt-1')}>
        {client.why && <Clamp text={client.why} />}
        {sure && <> <b>{sure}.</b></>}
      </div>
      {!!client.evidence?.length && <div className="mt-1 flex flex-wrap gap-x-2">{client.evidence.map((u) => <WebLink key={u} u={u} />)}</div>}
    </div>
  );
}

export function Company({ d }: { d: JobDetail }) {
  const c = d.companyResearch;
  const run = useRun();
  const r = c?.research;
  // A research run with nothing to show yet: its running text. Over shown research, the research stays (the run shows above the sections).
  if (d.progress?.step === 3 && !r) return <Loading progress={d.progress} />;
  if (!c) return <p>No research yet.</p>;
  const research = (intent?: 'refresh') => run.mutate({ id: d.id, kind: 'research', ...(intent && { intent }) });
  const searched = c.searchedAt;
  // The newest research found no client (searchedAt, its finish time): the not-enough-info state, with its own "I know the client". (A
  // live research run shows skeleton lines instead, but it never coexists with the research failure that would offer a second button.)
  if (searched) {
    return (
      <>
        <div className="rounded-md bg-mid-soft px-3 py-2 text-[13px] text-mid">
          <p><b>Not enough info:</b> we don't know who the client is, so the company was not researched.</p>
          {c.why && <Clamp text={c.why} />}
        </div>
        <p className="mt-1 text-xs text-muted-foreground">Searched {shortDate(searched)}.</p>
        <div className="mt-2 flex flex-wrap gap-1.5">
          <Button size="sm" variant="outline" disabled={run.isPending} onClick={() => research()}>Search again</Button>
          <KnowClient id={d.id} label="I know the client" />
        </div>
      </>
    );
  }
  const name = c.client?.name ?? r?.name;
  const stale = !!r?.stale;
  const older = `older than ${RESEARCH_TTL_DAYS} days`;
  return (
    <>
      {r && (
        // Inline flow, not a flex row: Refresh follows the text's last line (as in the prototype) instead of dropping to a line of its own.
        <div className="mb-1 text-xs leading-6 text-muted-foreground">
          <span>
            Researched {shortDate(r.researchedAt)} for {r.forJob ? `another job (${otherJob(r.forJob, d)})` : 'this job'} ·{' '}
            {stale ? <span className="text-mid">{older}</span> : `kept until ${shortDate(r.keptUntil)}`}
          </span>{' '}
          <Button size="sm" variant="outline" className="ml-1 h-6 px-2 align-middle text-xs" disabled={d.progress?.step === 3 || c.refreshing || run.isPending} onClick={() => research('refresh')}>{c.refreshing ? 'Refreshing…' : 'Refresh'}</Button>
        </div>
      )}
      {c.refreshing && stale && (
        <p className="my-2 rounded-md bg-mid-soft px-3 py-2 text-[13px] text-mid">This research is from {shortDate(r.researchedAt)}, {older}. Refreshing now; it is shown until the new one is ready.</p>
      )}
      {c.refreshError && (
        <div className="my-2 flex flex-wrap items-center gap-2 rounded-md bg-lo-soft px-3 py-2 text-[13px] text-lo">
          <span className="min-w-0 flex-1">Refresh failed: {c.refreshError.message.trim().replace(/\.+$/, '')}.{r && ` Showing the research from ${shortDate(r.researchedAt)}.`}</span>
          <Button size="sm" variant="outline" disabled={run.isPending} onClick={() => research('refresh')}>Retry</Button>
        </div>
      )}
      {/* The chain pairs the client with the post it was found for: research from before a re-read is shown without it. */}
      {/* A searched client shows how it was found even on an old parse with no posters; the arrows need the posters. */}
      {c.client && c.sinceRead && (!!d.parse?.postedBy?.length || c.client.how === 'search') && <Chain d={d} client={c.client} />}
      {name && <KnowClient id={d.id} label="Not the client? Set it" link />}
      {r ? <Facts r={r} /> : <p>No research yet.</p>}
    </>
  );
}

export function Description({ d }: { d: JobDetail }) {
  const p = d.parse;
  return (
    <>
      <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-1.5 text-[13px]">
        <dt className="text-muted-foreground">Technologies</dt>
        <dd className="flex flex-wrap gap-1">{p?.technologies?.length ? p.technologies.map((t) => <span key={t} className="rounded-full bg-muted px-2 py-px text-xs">{t}</span>) : p ? copy.notListed : null}</dd>
        <dt className="text-muted-foreground">Salary as posted</dt>
        <dd className="break-words">{d.salary ?? (p ? copy.notListed : null)}</dd>
        {/* Text the user pasted was read, not the link (often a login page); Open original post still opens the link. */}
        {(d.pasted || d.url !== '') && (
          <>
            <dt className="text-muted-foreground">{d.pasted ? 'Source' : 'Link'}</dt>
            <dd className="break-all">{d.pasted ? 'Pasted text' : isWeb(d.url) ? <a href={d.url} target="_blank" rel="noopener noreferrer" className="text-primary underline">{d.url}</a> : d.url}</dd>
          </>
        )}
      </dl>
      {p ? <p className="mt-2 whitespace-pre-line">{(p.description ?? '').trim() ? p.description : copy.notListed}</p> : <p>Not read yet.</p>}
      {!!p?.benefits.length && <p className="mt-2"><b>Benefits listed:</b> {p.benefits.join(', ')}</p>}
    </>
  );
}

export function Timeline({ d }: { d: JobDetail }) {
  return (
    <ul className="my-1 ml-1 border-l-2">
      {d.timeline.map((e, i) => (
        <li key={i} className="py-0.5 pl-3 text-[13px]">
          <time className="mr-2 text-muted-foreground">{shortDate(e.at)}</time>
          {e.fromStatus ? `Moved to ${statusLabel(e.toStatus)}` : d.byHand ? 'Added by hand' : 'Link added'}{e.outcome && ` (${e.outcome})`}{e.note && `: ${e.note}`}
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
