import { z } from 'zod';
import type { AutoDismiss } from './auto-dismiss';

export const STATUSES = ['initialized', 'ingested', 'applied', 'screening', 'interviewing', 'offered', 'negotiation', 'done'] as const;
export const Status = z.enum(STATUSES);
export type Status = z.infer<typeof Status>;
export const SYSTEM_STATUSES = ['initialized', 'ingested'] as const;
export const isSystemStatus = (s: string): boolean => (SYSTEM_STATUSES as readonly string[]).includes(s);

export const Outcome = z.enum(['Accepted', 'Rejected', 'Abandoned']);
export type Outcome = z.infer<typeof Outcome>;
export const RunKind = z.enum(['read', 'screen', 'research', 'score', 'round']);
export type RunKind = z.infer<typeof RunKind>;
const RunState = z.enum(['queued', 'running', 'done', 'failed', 'superseded']);
type RunState = z.infer<typeof RunState>;
/** The runs that move a job through ingest; `round` runs belong to a round, not the job. */
export type PipelineKind = Exclude<RunKind, 'round'>;
/** The ingest steps a job's progress counts: read, quick check, research, score. */
export const PIPELINE_STEPS = 4;
export const ErrorKind = z.enum([
  'needs_login', 'too_little_text', 'removed', 'linkedin_login', 'chrome_locked', 'site_blocked', 'blocked', 'interrupted', 'ai_timeout',
  'ai_auth', 'ai_quota', 'ai_billing', 'ai_config', 'ai_cli_missing', 'unknown',
]);
export type ErrorKind = z.infer<typeof ErrorKind>;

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
});
export type ParseOutput = z.infer<typeof ParseOutput>;
/** What the parse step asks for: the stored fields plus whether the page is one open posting at all. */
export const ParseCall = ParseOutput.extend({ isJobPosting: z.boolean() });

export const ResearchOutput = z.object({
  facts: z.array(z.object({
    key: z.enum(['size', 'stage', 'employee_sentiment', 'customer_sentiment', 'interview_process', 'benefits', 'news']),
    value: z.string(),
    sources: z.array(z.string()),
    vsPost: z.enum(['confirmed', 'conflicting', 'not_in_post']),
  })),
});
export type ResearchOutput = z.infer<typeof ResearchOutput>;

/** The quick check before research: an obvious misfit skips research and goes straight to the score. */
export const ScreenOutput = z.object({ obviousMisfit: z.boolean(), reason: z.string() });
export type ScreenOutput = z.infer<typeof ScreenOutput>;

export const BREAKDOWN_KEYS = ['skills', 'level', 'location', 'pay', 'culture'] as const;
const Breakdown = z.object({ skills: z.number(), level: z.number(), location: z.number(), pay: z.number(), culture: z.number() });
export const ScoreOutput = z.object({
  score: z.number(),
  rationale: z.string(),
  strengths: z.array(z.string()),
  gaps: z.array(z.string()),
  dealbreakersHit: z.array(z.string()),
  /** Sub-scores 0-10; runs scored before the breakdown existed have none. */
  breakdown: Breakdown.optional(),
});
export type ScoreOutput = z.infer<typeof ScoreOutput>;
/** What the score step parses: the stored fields. The prompt asks for the breakdown, but a reply without one still scores (none shown). */
export const ScoreCall = ScoreOutput;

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
  scheduledAt: z.iso.datetime().nullable(),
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
  company: string | null;
  title: string | null;
  workMode: ParseOutput['workMode'];
  location: string | null;
  salary: string | null;
  techs: string[];
  score: number | null;
  /** Scored against an older profile. Never set for a job with no score or while the profile is empty. */
  stale: boolean;
  /** A score run finished with no output and a profile now exists: never scored, so "not stale". */
  unscored: boolean;
  dealbreakerHit: boolean;
  daysInStatus: number;
  statusChangedAt: string;
  nextRound?: { n: number; kind: string; scheduledAt: string | null };
  roundCount: number;
  why: string | null;
  progress?: { step: 1 | 2 | 3 | 4; label: string; waiting?: string };
  /** The quick check found an obvious misfit, so research was skipped; null once research is asked for, or when it was not skipped. */
  researchSkipped: { reason: string } | null;
  /** Another job on the board whose post is the same role (company and title): this one stopped after its read. Null once "Not a duplicate",
   * once anything ran after that read, or while the other job is archived. */
  duplicateOf: { id: number; company: string; title: string } | null;
  /** The calendar day (YYYY-MM-DD, the user's local day) to follow up on, and why; null for none. */
  followUpOn: string | null;
  followUpReason: string | null;
  /** The newest failed pipeline run, shown until a later run of the same kind replaces it. */
  error?: { run: PipelineKind; kind: ErrorKind; message: string };
  archived: boolean;
}

export interface JobDetail extends JobSummary {
  parse: ParseOutput | null;
  research: ResearchOutput | null;
  scoreDetail: ScoreOutput | null;
  rounds: Round[];
  timeline: { fromStatus: Status | null; toStatus: Status; outcome: Outcome | null; note: string | null; at: string }[];
  /** Same as JobsData.noProfile: no resume, LinkedIn text or preferences yet. */
  noProfile: boolean;
  notes: string;
  /** The post was read from text the user pasted (or a PDF), not from its link. */
  pasted: boolean;
  profileVersion: number | null;
  scoredAt: string | null;
}

export interface CreateJobsResult {
  created: { url: string; id: number }[];
  new: string[];
  duplicates: { url: string; id: number; status: Status }[];
  archived: { url: string; id: number; archivedAt: string }[];
  invalid: string[];
  repeatedInBatch: string[];
}

export interface JobsData {
  jobs: JobSummary[];
  aiPaused?: { kind: ErrorKind; message: string };
  /** No resume, LinkedIn text or preferences yet, so jobs are not scored. */
  noProfile: boolean;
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

export interface ProfileData {
  preferences: Partial<Preferences>;
  resumeFile: string | null;
  resumeImportedAt: number | null;
  version: number;
  staleCount: number;
  unscoredCount: number;
  autoDismiss: AutoDismiss;
}
