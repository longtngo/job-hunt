import type { PostLine } from './ai-text';
import { z } from 'zod';
import type { AutoDismiss } from './auto-dismiss';
import { DAY, MAX_DAY, MIN_DAY, addDays } from './dates';
import type { SentForm } from './fill';
import type { ApplyDetails, ApplyRecord, ApplyReviewAt, ApplyState, ApplyStop } from './apply';
import type { Agreement, LearnedLine } from './learning';
import type { YourScores } from './your-scores';
import type { SEARCH_EVERY } from './search';
import type { ClosedEntry, ClosedReason } from './post-check';

export const STATUSES = ['initialized', 'ingested', 'applied', 'screening', 'interviewing', 'offered', 'negotiation', 'snoozed', 'done'] as const;
export const Status = z.enum(STATUSES);
export type Status = z.infer<typeof Status>;
export const SYSTEM_STATUSES = ['initialized', 'ingested'] as const;
export const isSystemStatus = (s: string): boolean => (SYSTEM_STATUSES as readonly string[]).includes(s);
/** The note on the status event a wake writes. */
export const SNOOZE_WAKE_NOTE = 'Back from snooze';
/** The states a job can be snoozed from: Done is finished and the system states are not the user's to park. */
export const SNOOZABLE: readonly Status[] = ['ingested', 'applied', 'screening', 'interviewing', 'offered', 'negotiation'];
const isStatus = (s: string): boolean => (STATUSES as readonly string[]).includes(s);
/** Which moves a user may make: Snoozed in from SNOOZABLE and out to anywhere but Initialized; Done back to To decide; else any move between the user's own states (never into Snoozed). */
export const canMove = (from: Status | string, to: Status | string): boolean =>
  from !== to &&
  isStatus(from) &&
  isStatus(to) &&
  ((to === 'snoozed' && (SNOOZABLE as readonly string[]).includes(from)) ||
    (from === 'snoozed' && to !== 'initialized') ||
    (from === 'done' && to === 'ingested') ||
    (!isSystemStatus(to) && to !== 'snoozed'));

export const Outcome = z.enum(['Accepted', 'Rejected', 'Abandoned']);
export type Outcome = z.infer<typeof Outcome>;
/** How the user finished a job that has outcome Abandoned, when it was not a pass. */
export const Ending = z.enum(['noReply', 'withdrew']);
export type Ending = z.infer<typeof Ending>;
/** How a Done job ended, as the user says it (`endedWord`). */
export type Ended = Ending | 'passed' | 'accepted' | 'rejected';
export const RunKind = z.enum(['read', 'match', 'screen', 'research', 'score', 'round', 'posts']);
export type RunKind = z.infer<typeof RunKind>;
const RunState = z.enum(['queued', 'running', 'done', 'failed', 'superseded']);
type RunState = z.infer<typeof RunState>;
/** The runs that move a job through ingest; `round` runs belong to a round, and `posts` is extra work after research, not a step. */
export type PipelineKind = Exclude<RunKind, 'round' | 'posts'>;
/** The ingest steps a job's progress counts: read, quick check, research, score. */
export const PIPELINE_STEPS = 4;
/** The outside-pay lookup's own time bound; its error copy names the same number of minutes. */
export const PAY_TIMEOUT_MS = 360_000;
export const ErrorKind = z.enum([
  'needs_login', 'too_little_text', 'removed', 'linkedin_login', 'chrome_locked', 'site_blocked', 'blocked', 'interrupted', 'ai_timeout',
  'ai_auth', 'ai_quota', 'ai_billing', 'ai_config', 'ai_cli_missing', 'unknown',
]);
export type ErrorKind = z.infer<typeof ErrorKind>;

const PostedBy = z.object({ name: z.string(), kind: z.enum(['aggregator', 'agency', 'recruiter', 'other']) });
export const ParseOutput = z.object({
  companyName: z.string(),
  positionTitle: z.string(),
  location: z.string().nullable(),
  workMode: z.enum(['Remote', 'Hybrid', 'Onsite']).nullable(),
  salary: z.string().nullable(),
  technologies: z.array(z.string()),
  description: z.string(),
  benefits: z.array(z.string()),
  companyClaims: z.array(z.string()),
  /** The intermediaries in the posting chain, poster first; [] is a direct post. Absent on a parse made before the chain was asked for. */
  postedBy: z.array(PostedBy).optional(),
  /** The employer when the post names it, else null. Absent on an old parse. */
  employer: z.string().nullable().optional(),
});
export type ParseOutput = z.infer<typeof ParseOutput>;
/** What the parse step asks for: the stored fields (the chain and employer required) plus whether the page is one open posting at all. */
export const ParseCall = ParseOutput.extend({ postedBy: z.array(PostedBy), employer: z.string().nullable(), isJobPosting: z.boolean() });

/** How long a company's research is reused before it is refreshed. */
export const RESEARCH_TTL_DAYS = 30;
/** When research finished at `t` (epoch ms) expires: reused before this instant, stale from it on. */
export const researchExpiresAt = (t: number): number => t + RESEARCH_TTL_DAYS * DAY;
export const TOPICS = [
  'financial_health', 'funding', 'layoffs', 'culture', 'turnover', 'employee_sentiment', 'interview_process', 'benefits', 'size', 'stage',
  'customer_sentiment', 'news', 'values', 'career_growth', 'work_life_balance', 'leadership', 'products', 'customers', 'equity', 'bonus',
] as const;
export type Topic = (typeof TOPICS)[number];
export type InsightKey = 'pay' | 'about' | 'culture' | 'career' | 'worklife' | 'leadership' | 'outlook' | 'other';
/** The company-insights subsections in display order; with OVERVIEW they partition TOPICS. */
export const INSIGHTS: readonly { key: InsightKey; title: string; topics: readonly Topic[] }[] = [
  { key: 'pay', title: 'Benefits & compensation', topics: ['equity', 'bonus', 'benefits'] },
  { key: 'about', title: 'About the company', topics: ['products', 'customers'] },
  { key: 'culture', title: 'Culture & values', topics: ['culture', 'values'] },
  { key: 'career', title: 'Career growth & development', topics: ['career_growth'] },
  { key: 'worklife', title: 'Work-life balance', topics: ['work_life_balance'] },
  { key: 'leadership', title: 'Leadership & management', topics: ['leadership'] },
  { key: 'outlook', title: 'Company growth, stability & outlook', topics: ['financial_health', 'funding', 'layoffs', 'stage', 'size', 'turnover', 'news'] },
  { key: 'other', title: 'Other', topics: ['interview_process', 'customer_sentiment'] },
];
export const OVERVIEW: { title: string; topics: readonly Topic[] } = { title: "What it's like to work there", topics: ['employee_sentiment'] };

const Summary = z.string().nullable().catch(null);
/** One short summary per subsection (pay has its own call); anything missing or malformed reads null. */
export const Summaries = z.object({
  overview: Summary, about: Summary, culture: Summary, career: Summary, worklife: Summary, leadership: Summary, outlook: Summary, other: Summary,
});
export type Summaries = z.infer<typeof Summaries>;

/** `YYYY`, `YYYY-MM` or `YYYY-MM-DD` naming a real date. */
const isRealDate = (s: string): boolean => {
  const m = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(s);
  if (!m) return false;
  if (+m[1] < 1990) return false; // a model's stamp for a pay page is never older than this
  const [y, mo, d] = [+m[1], m[2] ? +m[2] : 1, m[3] ? +m[3] : 1];
  const t = new Date(Date.UTC(y, mo - 1, d));
  t.setUTCFullYear(y); // Date.UTC maps years 0-99 to 19xx
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1; // an overflowing day (or 00) rolls the month
};
const PAY_MIN = 10_000;
const PAY_MAX = 10_000_000;
/** A pay figure as the model reports it: every field but `figure` repairs to null rather than failing the item. */
export const PayFigure = z.object({
  source: z.string().nullable().catch(null),
  title: z.string().nullable().catch(null),
  figure: z.string().min(1),
  shape: z.enum(['range', 'point']).nullable().catch(null),
  low: z.number().nullable().catch(null),
  high: z.number().nullable().catch(null),
  basis: z.enum(['base', 'total']).nullable().catch(null),
  asOf: z.string().nullable().catch(null),
  url: z.string().nullable().catch(null),
}).transform((p) => {
  // Plotted only as a plausible annual USD figure: an hourly rate or an absurd number stays listed as text with no range.
  const okRange = p.low !== null && p.high !== null && p.low >= PAY_MIN && p.low <= p.high && p.high <= PAY_MAX;
  return { ...p, low: okRange ? p.low : null, high: okRange ? p.high : null, asOf: p.asOf !== null && isRealDate(p.asOf) ? p.asOf : null };
});
export type PayFigure = z.output<typeof PayFigure>;
export const PayList = z.array(PayFigure.nullable().catch(null)).transform((a) => a.filter((p): p is PayFigure => p !== null)).catch([]);
export const PayCall = z.object({ pay: PayList, summary: z.string().nullable().catch(null) });
export type PayCall = z.infer<typeof PayCall>;
/** Stored, lenient read of the insights a research run kept; every key may be absent or junk. */
export const StoredInsights = z.object({
  summaries: Summaries.nullable().optional().catch(null),
  // a non-array stored `pay` is junk: null (not run), never [] (ran, found nothing); PayCall keeps the model-side repair to [].
  pay: z.unknown().transform((v) => (Array.isArray(v) ? PayList.parse(v) : null)).optional().catch(null),
  paySummary: z.string().nullable().optional().catch(null),
  payTitle: z.string().nullable().optional().catch(null),
  payError: z.string().nullable().optional().catch(null),
});

const FactFields = {
  key: z.enum(TOPICS),
  /** Null: nothing found for this topic. */
  value: z.string().nullable(),
  sources: z.array(z.string()),
  vsPost: z.enum(['confirmed', 'conflicting', 'not_in_post']),
};
/** Stored: research made before the topics were dated has no asOf. */
export const Fact = z.object({ ...FactFields, asOf: z.string().nullable().optional() });
export type Fact = z.infer<typeof Fact>;
/** What the research call asks for: every fact dated. */
export const ResearchCall = z.object({ facts: z.array(z.object({ ...FactFields, asOf: z.string().nullable() })), summaries: Summaries.nullable().catch(null) });

const Confidence = z.enum(['high', 'medium', 'low']);
/** The employer a research run settled on. */
export const Client = z.object({
  name: z.string(),
  how: z.enum(['post', 'user', 'search']),
  sure: Confidence.optional(),
  why: z.string().optional(),
  evidence: z.array(z.string()).optional(),
  /** A searched client: the poster the search named when the employer did not post the job, else null. Absent: searched before it was kept. */
  poster: z.string().nullable().optional(),
});
export type Client = z.infer<typeof Client>;
/** The web search for the employer behind an intermediary's post. `direct`: the employer posted the job itself. */
export const ClientCall = z.object({
  client: z.string().nullable(),
  poster: z.string().nullable(),
  direct: z.boolean(),
  confidence: Confidence,
  how: z.string(),
  evidence: z.array(z.string()),
});
export type ClientCall = z.infer<typeof ClientCall>;

/** Stored, lenient: an output with no `client` field is the old shape ({facts} only); a null client means "not enough info". */
export const ResearchOutput = z.object({
  client: Client.nullable().optional(),
  why: z.string().optional(),
  companyKey: z.string().optional(),
  facts: z.array(Fact).optional(),
});
export type ResearchOutput = z.infer<typeof ResearchOutput>;
export const isOldResearch = (o: unknown): o is { facts: Fact[] } =>
  o !== null && typeof o === 'object' && !('client' in o) && Array.isArray((o as { facts?: unknown }).facts);

/** The quick check before research: an obvious misfit skips research and goes straight to the score. */
export const ScreenOutput = z.object({ obviousMisfit: z.boolean(), reason: z.string() });
export type ScreenOutput = z.infer<typeof ScreenOutput>;

/** The copy judge's answer for one pair. confidence is an integer 0-100 as the model gave it; the handler keeps it only then and drops anything else (never clamps), so a wrong type reads as absent here. */
export const MatchVerdict = z.object({ verdict: z.enum(['same', 'different', 'unsure']), reason: z.string(), confidence: z.number().optional().catch(undefined) });
export type MatchVerdict = z.infer<typeof MatchVerdict>;

/** The most look-alikes one job lists and judges. */
export const LOOK_CAP = 12;
/** One look-alike of a job: the route that found it and the judge's answer (null: no verdict yet, or the check failed). `foundAt` (ISO): post looks only. */
export const Look = z.object({ id: z.number(), exact: z.boolean(), via: z.enum(['ai', 'post', 'title']), verdict: z.enum(['same', 'different', 'unsure']).nullable(), reason: z.string().optional(), confidence: z.number().optional(), foundAt: z.string().optional() });
export type Look = z.infer<typeof Look>;

/** The `match` step's stored output: the job judged the same (`copyOf`, null for none), the candidates asked, and each look-alike (`looks`).
 * `failed`: the judge gave the flag's look no verdict; with no flag, it gave some open look none. A known post is never a failed check.
 * `verdict` is set only when the flag's look was judged not the same (copyOf null): its reason and confidence are kept too. */
export const MatchOutput = z.object({ copyOf: z.number().nullable(), checked: z.array(z.number()), failed: z.boolean(), reason: z.string().optional(), confidence: z.number().optional(), verdict: z.enum(['different', 'unsure']).optional(), knownPost: z.object({ foundAt: z.string().optional() }).optional(), looks: z.array(Look).optional(), capped: z.boolean().optional() });
export type MatchOutput = z.infer<typeof MatchOutput>;

/** The `posts` step's search answer: other postings of the job's opening, as the model read them. */
export const PostsCall = z.object({ posts: z.array(z.object({ url: z.string(), site: z.string().nullable(), title: z.string().nullable(), location: z.string().nullable(), workMode: z.string().nullable(), salary: z.string().nullable(), technologies: z.array(z.string()).nullable(), description: z.string().nullable() })) });
export type PostsCall = z.infer<typeof PostsCall>;

export const BREAKDOWN_KEYS = ['skills', 'level', 'location', 'pay', 'bonus_equity', 'culture'] as const;
/** bonus_equity: absent = scored before it existed, null = not stated; a wrong-typed value reads as absent so it never fails a score or a stored read. */
const Breakdown = z.object({ skills: z.number(), level: z.number(), location: z.number(), pay: z.number(), bonus_equity: z.number().nullable().optional().catch(undefined), culture: z.number() })
  // The catch leaves a wrong-typed value as an undefined key; drop it so 'bonus_equity' in breakdown means a stored number or null.
  .transform((b): typeof b => {
    const { bonus_equity: v, ...rest } = b;
    return v === undefined ? rest : b;
  });
export type Breakdown = z.infer<typeof Breakdown>;
export type BreakdownKey = (typeof BREAKDOWN_KEYS)[number];
/** Each score's name for people. Here, not in your-scores.ts, because copy.ts needs it and your-scores.ts imports copy.ts. */
export const SCORE_LABEL: Record<BreakdownKey | 'overall', string> = {
  skills: 'Skills',
  level: 'Level',
  location: 'Location',
  pay: 'Pay',
  bonus_equity: 'Bonus & equity',
  culture: 'Culture',
  overall: 'Overall',
};
export const Adjustment = z.object({ criterion: z.enum(BREAKDOWN_KEYS), delta: z.number(), preferenceId: z.number(), because: z.string() });
export type Adjustment = z.infer<typeof Adjustment>;
/** Stored on a score run: the preference ids sent, the newest done learn run then (null with none), and the normalised adjustments. */
export const LearnedOutput = z.object({ sent: z.array(z.number()), runId: z.number().nullable(), adjustments: z.array(Adjustment) });
export type LearnedOutput = z.infer<typeof LearnedOutput>;
export const ScoreOutput = z.object({
  score: z.number(),
  rationale: z.string(),
  strengths: z.array(z.string()),
  gaps: z.array(z.string()),
  dealbreakersHit: z.array(z.string()),
  /** Sub-scores 0-10; runs scored before the breakdown existed have none. */
  breakdown: Breakdown.optional(),
  /** What bonus_equity was read from (at most 80 characters); null when it is null, absent on older runs. */
  bonusEquityFrom: z.string().nullable().optional().catch(null),
  /** The learned preferences this run sent and what they moved; runs without any have none. */
  learned: LearnedOutput.optional(),
  /** The Home city the pay band was read for (null: none set); runs scored before it was recorded have none and are never stale for it. */
  homeCity: z.string().nullable().optional(),
  /** The learned dealbreakers this run hit, as sent (id and text); written by the handler, absent when none. */
  learnedHits: z.array(z.object({ id: z.number(), text: z.string() })).optional(),
  /** Why each hit rule applies, keyed `d<id>`; a malformed value reads as absent. */
  dealbreakerWhy: z.record(z.string(), z.string()).optional().catch(undefined),
});
export type ScoreOutput = z.infer<typeof ScoreOutput>;
/** What the score step parses: the stored fields but `learned` and `homeCity`, which only the handler writes (a model's own is stripped). The prompt
 * asks for the breakdown, but a reply without one still scores (none shown). */
export const ScoreCall = ScoreOutput.omit({ learned: true, homeCity: true, learnedHits: true }).extend({
  /** Ids (`d<id>`) of the learned dealbreakers the job triggers: absent reads as [], a wrong type as null (malformed). */
  learnedHit: z.array(z.string()).nullable().default([]).catch(null),
});
/** The score call when learned preferences are sent: the model's adjustments, normalised against the ids sent before they are stored. */
export const ScoreLearnedCall = ScoreCall.extend({
  // The SDK sends this schema to the model, so it keeps the item's shape; but a bad item never fails the score (design section 9): it
  // reads as null, which normalizeAdjustments drops, and a missing one (optional in the schema the model gets) or a non-array reads as [].
  adjustments: z.array(z.object({ criterion: z.enum(BREAKDOWN_KEYS), delta: z.number(), preferenceId: z.string(), because: z.string() }).nullable().catch(null)).default([]).catch([]),
});
/** One learned dealbreaker the learn call returns: `from` restates a current rule, `replaces` supersedes one, `conflict` quotes the user's note. */
const DistilledRule = z.object({
  text: z.string(),
  jobs: z.array(z.number()),
  from: z.string().nullable().default(null),
  replaces: z.string().nullable().default(null),
  conflict: z.string().nullable().default(null),
});
export type DistilledRule = z.infer<typeof DistilledRule>;
/** The learn call: at most 6 preferences, each citing the jobs that show it and the current preference it restates (`from`). */
export const Distilled = z.object({
  preferences: z.array(
    z.object({ text: z.string(), criterion: z.enum(BREAKDOWN_KEYS), direction: z.enum(['higher', 'lower']), from: z.string().nullable(), jobs: z.array(z.number()) }),
  ),
  /** Lenient: a bad item reads as null, a non-array as null, absent stays undefined, so a format regression is countable, not silent. */
  dealbreakers: z.array(DistilledRule.nullable().catch(null)).nullable().optional().catch(null),
});
export type Distilled = z.infer<typeof Distilled>;

export const RoundOutput = z.object({
  people: z.array(z.object({ name: z.string(), summary: z.string(), sources: z.array(z.string()) })),
  likelyTopics: z.array(z.string()),
  tips: z.array(z.string()),
});
export type RoundOutput = z.infer<typeof RoundOutput>;

// Free-text fields (minSalary, titles, companySize, note) are strings: the design gives no structure for them.
export const Preferences = z.object({
  minSalary: z.string(),
  workMode: z.enum(['remote-only', 'remote-or-hybrid', 'any']),
  locations: z.array(z.string()),
  titles: z.string(),
  companySize: z.string(),
  preferredTech: z.array(z.string()),
  dealbreakers: z.array(z.string()),
  note: z.string(),
});
export type Preferences = z.infer<typeof Preferences>;

export const ROUND_OUTCOMES = ['Passed', 'Failed', 'Pending'] as const;
export const RoundPerson = z.strictObject({
  name: z.string().min(1).max(120),
  role: z.string().optional(),
  // Only http(s): the value is later opened by the LinkedIn reader and shown as a link.
  linkedinUrl: z.string().refine((u) => /^https?:\/\//i.test(u) && URL.canParse(u), 'must be an http(s) URL').optional(),
});
export type RoundPerson = z.infer<typeof RoundPerson>;
const RoundFields = {
  kind: z.string().min(1).max(120),
  // The form bounds the local day to MIN_DAY..MAX_DAY; in UTC that can land a day either side, so the instant gets a day of slack.
  scheduledAt: z.iso.datetime().refine((s) => s.slice(0, 10) >= addDays(MIN_DAY, -1) && s.slice(0, 10) <= addDays(MAX_DAY, 1), 'must be a date in 2000-2100').nullable(),
  people: z.array(RoundPerson).max(10),
  notes: z.string(),
};
export const RoundInput = z.strictObject({ ...RoundFields, scheduledAt: RoundFields.scheduledAt.optional(), notes: RoundFields.notes.optional() });
export type RoundInput = z.infer<typeof RoundInput>;
export const RoundPatch = z.strictObject({ ...RoundFields, outcome: z.enum(ROUND_OUTCOMES) }).partial();
export type RoundPatch = z.infer<typeof RoundPatch>;

export interface Round {
  id: number;
  n: number;
  kind: string;
  scheduledAt: string | null;
  people: RoundPerson[];
  notes: string;
  outcome: (typeof ROUND_OUTCOMES)[number] | null;
}

export interface JobSummary {
  id: number;
  url: string;
  status: Status;
  outcome: Outcome | null;
  /** Set only on a Done job; absent when the app moved it (and the user has not said otherwise). */
  ended?: Ended;
  /** A Done job the user answered "Same" while it waited as a copy (`ended` still reads passed). */
  sameCopy?: true;
  /** A Done job whose move was the app's (auto-dismiss, moved copy): an outcome edit back to Abandoned leaves it without `ended`. */
  appMoved?: true;
  company: string | null;
  /** Which branch `company` came from: the client research since the read found; that research found none ("Client not named"); the post
   * (its employer, or its own company); or the post's own company that is one of its posters by companyKey. Null with no read. */
  companySource: 'client' | 'notNamed' | 'post' | 'poster' | null;
  /** The server's own key for the employer, as History groups by it; absent when there is none (not named, a placeholder). */
  companyKey?: string;
  /** The intermediaries the post came through, poster first; [] for a direct post or an old parse. */
  via: string[];
  title: string | null;
  workMode: ParseOutput['workMode'];
  location: string | null;
  salary: string | null;
  /** The card's salary: `shortSalary` of the posted salary, read with the profile's Home city. */
  salaryShort: string | null;
  /** The job's open apply run, when it has one. */
  applying?: { runId: number; state: ApplyState };
  /** The agent already submitted an application for this job (it is back in the Inbox after an Undo). */
  agentApplied?: boolean;
  techs: string[];
  /** The effective score: the weighted average of the criteria that have a value (yours or the AI's breakdown), capped at 2 on a dealbreaker hit (effectiveScore). */
  score: number | null;
  /** No score is shown while the job's skill match is being made. */
  matching?: true;
  /** The filter has not decided this job yet: it waits for the skill match. */
  owed?: true;
  /** How many of the six criteria you rated. */
  ratedByYou: number;
  /** The score is all yours: all six criteria rated. */
  scoreYours: boolean;
  /** Scored against an older profile. Never set for a job with no score or while the profile is empty. */
  stale: boolean;
  /** A score run finished with no output and a profile now exists: never scored, so "not stale". */
  unscored: boolean;
  dealbreakerHit: boolean;
  /** Never had its detail opened (viewed_at null); a job is never made new again. */
  isNew: boolean;
  /** The job is in To decide by a move back out of Done or out of Snoozed (the automatic wake included); auto-dismiss never takes it again. */
  movedBack: boolean;
  /** The state a snoozed job was snoozed from (its newest status event's from); null when not snoozed. */
  snoozedFrom: Status | null;
  /** When a snoozed job wakes (ISO); null when not snoozed. */
  snoozeUntil: string | null;
  /** When the waker last brought this job back (ISO); null if it never did or the user has moved it since. */
  wokeAt: string | null;
  /** The closed job this one was a copy of, while nothing but the app moved it since it came back. */
  backFrom?: number;
  /** Entered by the user, not read from a link. */
  byHand: boolean;
  statusChangedAt: string;
  nextRound?: { n: number; kind: string; scheduledAt: string | null };
  roundCount: number;
  why: string | null;
  /** `phase`, on a research run only: finding the client behind a poster, or researching a known company. */
  progress?: { step: 1 | 2 | 3 | 4; label: string; waiting?: string; phase?: 'finding' | 'researching'; /** The step's place and the count of steps that actually run, when a step is skipped (a hand job has no read). */ at?: number; of?: number };
  /** The quick check found an obvious misfit, so research was skipped; null once research is asked for, or when it was not skipped. */
  researchSkipped: { reason: string } | null;
  /** Another job, on the board or not, whose post is the same role; set by the read's exact check or the `match` step. Null once Not the same job. */
  duplicateOf: JobRef | null;
  /** The job this one is a copy of that you applied to (or were rejected from), by flag, by the reverse flag, or by the same exact role,
   * whatever Apply anyway says (appliedCopy); null for none or while it has no readable read. */
  blockedBy: JobRef | null;
  /** Apply for me refuses this job: it has an applied copy and the user did not choose Apply anyway. */
  copyBlock: boolean;
  /** The user chose Apply anyway (jobs.apply_again_at). */
  applyAgain: boolean;
  /** A copy stopped by its flag (the API's stoppedByFlag): flagged, not overridden, not in the Inbox yet; true even while `duplicateOf` is null (the other job has no readable read). */
  stopped: boolean;
  /** The newest job at the same company, another role, that you applied to; never the blocking or a same-role job. */
  similarApplied: JobRef | null;
  /** The newest done copy check since the read failed (the AI check did not run). */
  matchFailed: boolean;
  /** How `duplicateOf` was set: the read's exact title check, the AI judge, or `post` (a known post of a job you have). */
  matchedBy: 'title' | 'ai' | 'post' | null;
  /** When research found the post that made this a copy (ISO), for `matchedBy` 'post'. */
  knownPostAt?: string;
  /** The AI judge's confidence (0-100) and reason for `duplicateOf`, from the newest match since the read; absent when the judge gave none. */
  matchConfidence?: number;
  matchReason?: string;
  /** Set when the AI judged the flagged original not the same (different or unsure); the confidence and reason above are then for that answer. */
  matchVerdict?: 'different' | 'unsure';
  /** Every look-alike; card jobs only. `skills`: how many of this post's skills the look's post lists. */
  looks?: LookView[];
  /** A match is running: looks with a verdict out of all. */
  lookProgress?: { done: number; of: number };
  /** There were more look-alikes than LOOK_CAP. */
  lookCapped?: true;
  /** The AI moved this copy to Done and that move is still its newest event (answered with OK or not): the move's event and the AI's confidence. */
  moved?: { eventId: number; confidence: number };
  /** The calendar day (YYYY-MM-DD, the user's local day) to follow up on, and why; null for none. */
  followUpOn: string | null;
  followUpReason: string | null;
  /** The newest failed pipeline run, shown until a later run of the same kind replaces it. */
  error?: { run: PipelineKind; kind: ErrorKind; message: string };
  archived: boolean;
  /** The job's side chat has at least one message. */
  hasChat: boolean;
  /** When it was first moved to Applied, else when the agent first submitted the application (ISO); absent otherwise. */
  appliedOn?: string;
}

/** A Look as the page shows it: the other job in place of its id. */
export interface LookView {
  job: JobRef;
  exact: boolean;
  via: Look['via'];
  verdict: Look['verdict'];
  reason?: string;
  confidence?: number;
  foundAt?: string;
  dismissed: boolean;
  /** A moved copy only: the user said Same about it (a Same answer of the move's run; a plain OK is none). */
  same?: true;
  /** With `same`, or a dismissed look's Different: until when the server takes its Undo (ISO). */
  undoUntil?: string;
  /** The server takes a Same on it now (`sameable`): a copy waiting for you, or a moved copy still unanswered, and the look still asked. */
  canSame?: true;
  /** The server takes a Different on it now (`differentable`): not archived or finished by your Same, the look neither closed since nor
   * flagged against this copy (the flag itself stays answerable), and not answered Same on the judged run. */
  canDifferent?: true;
  /** Not dismissed here, but ruled out from the other job: it is flagged against this one, or was answered Different there. A check that
   * failed on it is no failure. */
  answeredThere?: true;
  skills: { shared: number; total: number };
}

/** One dated entry of another job's history: it was applied to (appliedAt), moved to Done, archived, or is in the Inbox. */
export type HistoryItem = { kind: 'applied' | 'done' | 'archived' | 'inbox'; outcome?: Outcome; at: string; /** This move to Done was the AI's, as a copy of another job. */ byAi?: true; /** With `byAi`: the copy was a post research found, not the AI's judgement. */ byPost?: true;
  /** A move to Done: how it ended, as `JobSummary.ended`; absent for one the app made. */ ended?: Ended;
  /** A move to Done: the user's "Same" answer on a waiting copy. */ sameCopy?: true;
  /** A move to Done the still-open check made: the post had closed. */ closed?: true };
/** Another job as a sentence names it: its company with the source and posters the web needs to name a job with no client found by its
 * post ("the Ladders → Dice post"), and its title. */
export type JobRef = Pick<JobSummary, 'id' | 'company' | 'companySource' | 'via' | 'url' | 'status' | 'archived'> & { title: string; history: HistoryItem[] };

/** The read run's output keeps the line beside the parse, under `aiLine`; it never enters a prompt. */
export const StoredPostLine = z.object({ aiLine: z.object({ kind: z.enum(['word', 'ai']), quote: z.string() }).nullable() });

/** The job's company section (design section 4, View and DTO); the `JobDetail.companyResearch` field. Null means no research yet. */
export interface CompanyView {
  client: Client | null;
  /** The research `client` comes from ran since the newest read. False after a re-read whose research has not run (the quick check
   * skipped it, or it failed or waits): the client was found for the earlier post, so the view does not pair it with this post's posters. */
  sinceRead: boolean;
  why?: string;
  /** finishedAt of a run that found no client. */
  searchedAt?: string;
  research: {
    name: string;
    researchedAt: string;
    /** researchExpiresAt(researchedAt), by the server: the research is kept until this instant. */
    keptUntil: string;
    /** The server clock is at or past keptUntil. */
    stale: boolean;
    forJob: JobRef | null;
    own: boolean;
    old: boolean;
    /** Null: a record from before summaries existed. */
    summaries: Summaries | null;
    facts: Fact[];
  } | null;
  /** This job's own outside pay (from its newest done research run, not the shown company record); null when that run checked no pay. */
  pay: { figures: PayFigure[]; summary: string | null; error: string | null; title: string | null; checkedAt: string } | null;
  /** A research run with intent refresh is live. */
  refreshing: boolean;
  refreshError?: { message: string; at: string };
}

/** What is known about one company, whichever of its jobs it was found for. */
export interface CompanyInfo {
  research: CompanyView['research'];
  /** The job a refresh (or a first research) runs on; null when no job's refresh would search the shown research again. */
  researchJobId: number | null;
  /** A research run of any of its jobs is queued or running. */
  refreshing: boolean;
  /** The company's last research run failed, and nothing newer is shown. */
  researchError?: { message: string; at: string };
}

/** Another post of the same opening, as the job page lists it; `employer`: the employer's own site. */
export interface OtherPost { urlKey: string; url: string; site: string; title: string | null; employer: boolean;
  /** A job of yours that was folded into this one (backlog 289): its id, when it was moved, and the app's confidence. Absent for a post research found. */
  folded?: { jobId: number; at: string; confidence?: number } }
/** One of the user's jobs in the picker of backlog 69. `standing`: "To decide", "Passed Dec 16". */
export interface JobPick { id: number; title: string; company: string; standing: string; site: string }
/** `near`: at the same company, closest title first; `rest`: newest first. `company`: null when not known. */
export interface JobPicks { company: string | null; near: JobPick[]; rest: JobPick[] }
/** Why a job cannot become another post of another one: applied to, typed by hand, or work of the user's own on it; `waiting`: the other one is itself a copy that waits for an answer. */
export type KeptWhy = 'applied' | 'hand' | 'work' | 'waiting';
/** What adding a link, or "Same job", came to. Only `linked` wrote anything; `change` undoes it. `post`: the link is on another job's list; `job`: it
 * is a job of its own. Both wait for the user's word (`confirm`: that job's id). `reverse`: the other way round would work. `from`: the job it was moved from. */
export type LinkResult =
  | { state: 'linked'; change: number; site: string; from?: JobRef; into: JobRef }
  | { state: 'here'; urlKey: string }
  | { state: 'post' | 'job'; job: JobRef }
  | { state: 'kept'; why: KeptWhy; reverse: boolean; job: JobRef };
export interface OtherPosts { state: 'not-searched' | 'loading' | 'error' | 'done'; searchedAt?: string; items: OtherPost[] }

export interface JobDetail extends JobSummary {
  /** This link is another post of `job` (backlog 289); absent for a job of its own. `waiting`: the app moved it and you have not answered. */
  foldedInto?: { job: JobRef; eventId: number; at: string; by: 'app' | 'person'; confidence?: number; waiting: boolean };
  /** Optional: `JobDetail` is fetched with no zod parse; absent reads as not searched. */
  otherPosts?: OtherPosts;
  parse: ParseOutput | null;
  /** The post's line aimed at applicants or AI (ai-text.ts): what the newest read stored, else what the search snippet says. */
  postLine?: PostLine | null;
  /** Named companyResearch because JobSummary.company is already the company's name. */
  companyResearch: CompanyView | null;
  /** Every other job at the same company (roleCompanyKey), newest first; `same` marks the flagged, blocking or same-role one.
   * `[]`: a known company with no other jobs; null: no company key (not named, poster only, placeholder), so there is nothing to list. */
  companyJobs: (JobRef & { same: boolean })[] | null;
  /** The posted salary's band for the Home city, as the card shows it; null when the card shows the text. */
  postRange: { low: number; high: number } | null;
  scoreDetail: ScoreOutput | null;
  /** Your current ratings; a key you never set or cleared is absent. */
  yourScores: YourScores;
  /** Your note per criterion (foldNotes over the job's 'note' rows); a criterion you cleared has no entry. Optional, and
   * an absent field is none: `JobDetail` is fetched with no zod parse, so a mock or a captured body that omits it is
   * `undefined` at runtime. Every read is spelled `d.yourNotes?.[k]`. */
  yourNotes?: Partial<Record<BreakdownKey, string>>;
  /** The weights this job's score was computed with (ProfileData.scoreWeights), so the browser's overall box averages with the
   * same numbers the server used for the tile. Optional, and an absent field is all 1 in the browser: `JobDetail` is fetched
   * with no zod parse, so nothing there can tell an absent field from a stored one. */
  scoreWeights?: Record<BreakdownKey, number>;
  /** The job's calculated skill match; null or absent with none. */
  skillScore: number | null;
  /** The required skills the match found, of those the post asks for. */
  skillCounts: { matched: number; total: number } | null;
  /** The skills part of the score in percent (`ScoreRules.share`); null when the match is off. */
  scoreShare: number | null;
  /** The filter's line (`ScoreRules.line`). */
  scoreLine: number;
  rounds: Round[];
  /** What the agent sent each time it applied for you, oldest first; absent when it never did. */
  applyRecords?: { runId: number; at: string; record: ApplyRecord }[];
  /** The forms you submitted after Fill the form, oldest first (backlog 287). */
  sentForms?: SentForm[];
  timeline: { fromStatus: Status | null; toStatus: Status; outcome: Outcome | null; note: string | null; at: string; /** The still-open check closed the job here. */ closed?: true; /** Which resume went out with this move is known (backlog 249). */ resumeSent?: true; /** The form of yours, or the agent's run, that made this move. */ form?: number; run?: number }[];
  /** What the last still-open check of the post found; only while the job is in To decide. */
  postCheck?: { result: 'open' | 'signed_out' | 'blocked'; at: string };
  /** A job back in To decide that the check once closed: why and when. */
  closedBefore?: { reason: ClosedReason; at: string };
  /** The user's move that left this job Done, while it is still the newest move: what PATCH jobs/:id/status/note changes. */
  doneMove?: { eventId: number; note: string | null };
  /** Same as JobsData.noProfile: no resume, LinkedIn text or preferences yet. */
  noProfile: boolean;
  notes: string;
  /** The post was read from text the user pasted (or a PDF), not from its link. */
  pasted: boolean;
  profileVersion: number | null;
  scoredAt: string | null;
  /** Whether and how learned preferences moved the score; null with no real score. */
  learning: LearnedLine | null;
}

export interface CreateJobsResult {
  created: { url: string; id: number }[];
  new: string[];
  /** `post`: the link is another post of the job `id` (a folded copy's, or a sure known post), which is named here. */
  duplicates: { url: string; id: number; status: Status; post?: JobRef }[];
  archived: { url: string; id: number; archivedAt: string }[];
  invalid: string[];
  repeatedInBatch: string[];
}

export interface RejectedEntry {
  jobId: number;
  eventId: number;
  score: number;
  below: number;
  refresh: boolean;
  at: string;
  /** The learned rule that rejected it: `id` is the rule's active row now (null once deleted or rewritten), `text` the wording the score hit,
   * `support`/`movedBack` how it stands now and `min` the move-backs that pause it; `deleted`: the user removed it. Absent when no rule did. */
  rule?: { id: number | null; text: string; why: string | null; support: number; movedBack: number; min: number; deleted: boolean };
  /** The user's own dealbreaker the score hit, when no learned rule is named. */
  dealbreaker?: string;
}

/** The user's switch for moving confident copies to Done, and the least confidence (50-100) that moves one. */
export const DupAuto = z.strictObject({ enabled: z.boolean(), min: z.int().min(50).max(100) });
export type DupAuto = z.infer<typeof DupAuto>;
/** The setting before the user changes it (the API's column defaults match it). */
export const DUP_AUTO_DEFAULT: DupAuto = { enabled: true, min: 85 };

/** A copy the AI moved to Done: the job, the event that moved it, the job it copies, how sure the AI was (0-100) and when (ISO). */
export interface DuplicateEntry {
  jobId: number;
  eventId: number;
  dupOf: number;
  confidence: number;
  at: string;
  /** Listed look-alikes of the move's run; 1 for a row without looks. */
  looks: number;
}

/** One answer the user gave on a moved copy (the track record): same = the user agreed it is the same job. */
export interface DupAnswer {
  jobId: number;
  otherId: number;
  title: string;
  company: string;
  confidence: number;
  same: boolean;
  at: string;
}

/** What a user's action on a rejected job teaches the scorer. */
export type SignalKind = 'ok' | 'moved_back' | 'applied' | 'pass';

/** A link folded into a job you have (backlog 289): not a job, so not in `JobsData.jobs`. `jobId`, `title`, `company`, `url` are the
 * copy's (title and company null while it has no readable read); `into` is the job it is a post of. `waiting`: the app moved it and you
 * have not answered; `mine`: the app moved it and no search added it. */
export interface FoldedLink {
  jobId: number;
  eventId: number;
  at: string;
  by: 'app' | 'person';
  confidence?: number;
  waiting: boolean;
  mine: boolean;
  title: string | null;
  company: string | null;
  url: string;
  into: JobRef;
  /** As `JobSummary.ended`: how the user finished it; absent for one the app moved. */
  ended?: Ended;
}

export interface JobsData {
  jobs: JobSummary[];
  /** Every folded link, newest first; absent with none, and from an older API. */
  folded?: FoldedLink[];
  aiPaused?: { kind: ErrorKind; message: string };
  /** No resume, LinkedIn text or preferences yet, so jobs are not scored. */
  noProfile: boolean;
  /** Jobs moved to Done below the line and not yet confirmed, best score first. */
  rejected: RejectedEntry[];
  /** Copies the AI moved to Done, still waiting for the user's OK. */
  duplicates?: DuplicateEntry[];
  /** Jobs whose post closed, still waiting for the user's answer, newest first. The API always sends it (empty when none); absent from an older one. */
  closed?: ClosedEntry[];
  /** LinkedIn jobs in To decide the check could not read while signed out. */
  linkedinUnchecked?: number;
  /** The user's auto-dismiss line. */
  line: number;
  /** The server's clock (ISO) when it built the list; an older API has none. */
  now?: string;
}

export interface RunRow {
  id: number;
  kind: RunKind;
  state: RunState;
  error: string | null;
  outputJson: string | null;
  createdAt: string;
  roundId: number | null;
}

export const LinkedinLoginState = z.enum(['none', 'ok', 'expired']);
export type LinkedinLoginState = z.infer<typeof LinkedinLoginState>;
export const LinkedinSource = z.enum(['linkedin', 'pdf', 'paste']);
export type LinkedinSource = z.infer<typeof LinkedinSource>;
export const LinkedinIntegration = z.object({
  added: z.boolean(),
  login: z.object({ state: LinkedinLoginState, at: z.number().nullable(), readOkAt: z.number().nullable() }),
  profile: z.object({ chars: z.number(), source: LinkedinSource.nullable(), addedAt: z.number().nullable() }).nullable(),
  task: z.object({ kind: z.enum(['check', 'profile']), running: z.boolean(), error: z.string().optional() }).nullable(),
  view: z.enum(['none', 'starting', 'open']),
});
export type LinkedinIntegration = z.infer<typeof LinkedinIntegration>;

/** The Greenhouse sign-in on the apply browser. `task` is Check now: its error is the row's message. */
export const GreenhouseIntegration = z.object({
  added: z.boolean(),
  login: z.object({ state: z.enum(['ok', 'expired', 'none']), at: z.number().nullable() }),
  task: z.object({ running: z.boolean(), error: z.string().optional() }).nullable(),
  view: z.enum(['none', 'starting', 'open']),
});
export type GreenhouseIntegration = z.infer<typeof GreenhouseIntegration>;

/**
 * One input to the live LinkedIn view (I5). Strict: no button or modifier fields (the server always sends a left button
 * and no modifiers, so a client cannot middle- or ctrl-click a link into a page outside the view). Coordinates are page
 * pixels inside the 1366x900 viewport.
 */
export const ViewKey = z.enum(['Enter', 'Backspace', 'Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Delete', 'Home', 'End']);
export type ViewKey = z.infer<typeof ViewKey>;
const coord = { x: z.number().min(0).max(1366), y: z.number().min(0).max(900) };
export const ViewInput = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('click'), ...coord, clickCount: z.union([z.literal(1), z.literal(2)]) }),
  z.strictObject({ type: z.literal('wheel'), ...coord, dx: z.number().min(-10_000).max(10_000), dy: z.number().min(-10_000).max(10_000) }),
  z.strictObject({ type: z.literal('key'), key: ViewKey }),
  z.strictObject({ type: z.literal('text'), text: z.string().min(1).max(2000) }),
  z.strictObject({ type: z.literal('back') }),
  z.strictObject({ type: z.literal('reload') }),
]);
export type ViewInput = z.infer<typeof ViewInput>;

/** Why the live LinkedIn view closed. */
export type ViewCloseReason = 'login' | 'delete' | 'idle' | 'no-poll' | 'shutdown' | 'launch-failed' | 'error';
/** One answer from the live LinkedIn view's frame poll (no answer: nothing changed within 15 s, a 204). */
export type ViewFrame = {
  seq: number;
  jpeg?: string;
  path?: string;
  state: 'starting' | 'open' | 'logged-in' | 'closed';
  /** Starting, queued on the lane behind another holder (a pipeline read, Check now): until the grant. */
  waiting?: true;
  name?: string;
  reason?: ViewCloseReason;
  viewId: string;
};

/** One criterion's weight: 0-5 in half steps. */
// ponytail: no .finite() - zod 4's z.number() already refuses NaN, Infinity and -Infinity (measured 2026-12-12 against
// the installed 4.6.7, and pinned in schemas.spec.ts, because neither HTTP nor jsdom's number input can send those
// three). Ceiling: the refusal is zod's, not ours. Upgrade: add .finite() if a zod major stops refusing them.
const Weight = z.number().min(0).max(5).multipleOf(0.5);
/** How much each criterion counts in the overall. Strict, and all six required: a lenient z.object STRIPS an unknown
 * key, so a card sending a seventh would accept the save, show it saved, never write the column, and let the reader
 * default that weight to 1 - a silent loss on the write side. The six keys stay hand-written (a schema built from
 * BREAKDOWN_KEYS would grow a seventh when a criterion is added, and reject today's six-key card). */
export const scoreWeights = z.strictObject({ skills: Weight, level: Weight, location: Weight, pay: Weight, bonus_equity: Weight, culture: Weight });

export interface ProfileData {
  preferences: Partial<Preferences>;
  resumeFile: string | null;
  /** The name of the file applications get: the approved general resume's while on, else the upload's. */
  applyResume: string | null;
  applyResumeSource: 'uploaded' | 'general' | null;
  resumeImportedAt: number | null;
  version: number;
  /** Each criterion's weight. Every install reads all 1 until the Score weights card saves (scoreWeightsFromProfile). */
  scoreWeights?: Record<BreakdownKey, number>;
  staleCount: number;
  unscoredCount: number;
  autoDismiss: AutoDismiss;
  /** Move confident copies to Done by itself, from this confidence up. Optional like `duplicates`: older fixtures omit it. */
  dupAuto?: DupAuto;
  /** Every counted answer on a moved copy (same is not null), newest first; the page shows them 10 at a time. */
  dupAnswers?: DupAnswer[];
  homeCity: string | null;
  /** "Use these when scoring": the score prompt gets the learned preferences. */
  useLearned: boolean;
  /** The name LinkedIn showed at the last live login; null when unknown, logged out or removed. */
  name: string | null;
  /** "Apply for me": your application details, when the agent stops, and how long a stopped form stays open (minutes). */
  apply: ApplyDetails;
  applyStop: ApplyStop;
  applyReviewAt: ApplyReviewAt;
  applyKeepOpenMin: number;
  /** Most tool calls the AI may make per answer (Settings, 1-TOOL_CALLS_MAX). */
  toolCalls: number;
  /** How often To decide's posts are checked for having closed, in hours (SEARCH_EVERY); null = off. */
  closedEveryHours?: (typeof SEARCH_EVERY)[number] | null;
}
/** The limit on AI tool calls per answer: its default and its top (Settings, `toolCalls`). */
export const TOOL_CALLS_MIN = 1;
export const TOOL_CALLS_DEFAULT = 8;
export const TOOL_CALLS_MAX = 50;

/** A learned dealbreaker rule as the Profile shows it. */
export interface LearnedRule {
  id: number;
  text: string;
  state: 'rejecting' | 'waiting' | 'paused' | 'off';
  on: boolean;
  support: number;
  moveBacks: number;
  block: 'conflict' | 'newer' | null;
  blockWhy: string | null;
  /** What a conflict is with: the user's own dealbreaker chip, or their note. Null when not blocked by a conflict. */
  conflictWith: 'note' | 'dealbreaker' | null;
  /** The jobs that back it now, newest first. */
  sources: { jobId: number; title: string; company: string; comment: string | null; rating: number | null }[];
}

/** The Profile's "How the scorer learns from you" section (`GET /learning`). */
export interface LearningData {
  /** Jobs the learn run can learn from: rated, plus commented. */
  lessons: number;
  comments: number;
  /** Comments or low ratings a rule needs before it rejects (profile.learnRuleMin). */
  ruleMin: number;
  dealbreakers: LearnedRule[];
  rated: number;
  /** Up to 3 company names of the newest rated jobs, for the 3-rating state. */
  ratedNames: string[];
  agreement: Agreement;
  differ: { criterion: BreakdownKey; delta: number }[];
  /** Active preferences: the user's first, then learned by support. */
  prefs: { id: number; text: string; criterion: BreakdownKey | null; origin: 'learned' | 'user'; support: number | null }[];
  use: boolean;
  signals: { rated: number; movedBack: number; applied: number; pass: number; ok: number; weight: number };
  run: { state: 'running' | 'done' | 'failed'; at: string; error?: string } | null;
}

/** Per-field bounds for a job entered by hand. */
/** Nothing is learned, and no preference reaches a score prompt, below this many rated jobs (here so the copy can name it). */
export const LEARN_MIN = 5;
/** The most links one `POST /api/jobs` takes. Each link is a row, a key lookup and a queued read, and a 1,000-link batch OOM-killed
 * an isolated API at a 2 GB cap (~/reports/job-hunt/2026-12/2026-12-17/b45-ff-review/ffB-api2.log), so a batch is refused whole above it. */
export const JOBS_BATCH_MAX = 50;
/** The most ids one listed-ids request may carry (the api refuses more; the web app splits a longer list). */
export const LISTED_MAX = 10_000;
export const MANUAL_MAX = { company: 200, title: 200, url: 2000, location: 200, salary: 500, description: 50_000, notes: 50_000 } as const;
const trimmed = (max: number) => z.string().transform((s) => s.trim()).pipe(z.string().max(max));
export const ManualJobInput = z.strictObject({
  company: trimmed(MANUAL_MAX.company).pipe(z.string().min(1)),
  title: trimmed(MANUAL_MAX.title).pipe(z.string().min(1)),
  url: trimmed(MANUAL_MAX.url).optional(),
  location: trimmed(MANUAL_MAX.location).optional(),
  workMode: z.enum(['Remote', 'Hybrid', 'Onsite']).optional(),
  salary: trimmed(MANUAL_MAX.salary).optional(),
  description: z.string().max(MANUAL_MAX.description).optional(),
  notes: z.string().max(MANUAL_MAX.notes).optional(),
  anyway: z.boolean().optional(),
});
export type ManualJobInput = z.input<typeof ManualJobInput>;
export type CreateManualResult = { created: { id: number } } | { duplicate: JobSummary; sameLink: boolean };
