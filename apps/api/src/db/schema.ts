import { sql } from 'drizzle-orm';
import { APPLY_OPEN_STATES, APPLY_SLOT_STATES, DUP_AUTO_DEFAULT, TOOL_CALLS_DEFAULT, type ApplyRecord } from '@jh/shared';
import { blob, check, index, integer, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

const ts = (name: string) => integer(name, { mode: 'timestamp_ms' });

export const jobs = sqliteTable('jobs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  url: text('url').notNull(),
  urlKey: text('url_key').notNull().unique(),
  status: text('status').notNull(),
  outcome: text('outcome'),
  archivedAt: ts('archived_at'),
  statusChangedAt: ts('status_changed_at').notNull(),
  createdAt: ts('created_at').notNull(),
  /** When the detail was first opened; null = new. No default, so every insert starts new. */
  viewedAt: ts('viewed_at'),
  /** Entered by the user: saved with its typed fields as a done read, so nothing is read on save; Score it runs the rest. */
  byHand: integer('by_hand', { mode: 'boolean' }).notNull().default(false),
  sourceText: text('source_text'),
  /** The user said not to adjust this job's score for learned preferences; the next score run sends none. */
  noAdjust: integer('no_adjust', { mode: 'boolean' }).notNull().default(false),
  notes: text('notes'),
  /** The job this one looks like the same role as (set when its read finished); cleared by "Not a duplicate". */
  duplicateOf: integer('duplicate_of'),
  /** Before `notDuplicates`: the one job the user said this one is not a duplicate of. Read, never written (dismissedOf). */
  notDuplicateOf: integer('not_duplicate_of'),
  /** Every job the user said this one is not a duplicate of, so a re-read does not flag those pairs again. */
  notDuplicates: text('not_duplicates', { mode: 'json' }).$type<number[]>(),
  /** The calendar day (YYYY-MM-DD, the user's local day) to follow up on; null for none. */
  followUpOn: text('follow_up_on'),
  /** Why to follow up, at most 120 characters; only kept while a date is set. */
  followUpReason: text('follow_up_reason'),
  /** The employer the user typed ("I know the client"); it wins over the post and the search. Null for none. */
  clientOverride: text('client_override'),
  /** "Apply anyway": the user chose to apply to this copy of an applied job; null shows that you applied to another copy. Undo clears it. */
  applyAgainAt: ts('apply_again_at'),
  /** The staleOkKey a dismissed Score stale label was made under; null: not dismissed. */
  staleOk: text('stale_ok'),
  /** When a snoozed job comes back on its own; null when not snoozed, or snoozed with no wake date (snoozeForever). */
  snoozeUntil: ts('snooze_until'),
  /** Snoozed with no wake date: the waker never wakes it. A wake time always wins over this flag. */
  snoozeForever: integer('snooze_forever', { mode: 'boolean' }).notNull().default(false),
  /** When the user dismissed the Woke badge (opened the job or clicked its x); a wake at or before it no longer shows. */
  wakeSeenAt: ts('wake_seen_at'),
  /** When the still-open check last read the post; null: never, or moved back since. */
  checkAt: ts('check_at'),
  /** What that read said (JobCheck), as JSON. */
  checkJson: text('check_json'),
});

export const statusEvents = sqliteTable('status_events', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  jobId: integer('job_id')
    .notNull()
    .references(() => jobs.id),
  fromStatus: text('from_status'),
  toStatus: text('to_status').notNull(),
  outcome: text('outcome'),
  note: text('note'),
  at: ts('at').notNull(),
  /** This move set the job's default follow-up (a move to Applied with none), so undoing it clears that follow-up again. */
  followUpSet: integer('follow_up_set', { mode: 'boolean' }),
  /** Set only when the score after a research refresh dismissed the job, marking it "after a research refresh"; the Rejected list's
   * score and line are dismiss_score and dismiss_below. */
  refreshScore: real('refresh_score'),
  refreshBelow: integer('refresh_below'),
  /** Set only when the job was dismissed for scoring below the user's line: its score at the time. */
  dismissScore: real('dismiss_score'),
  /** The line (1-10) that score fell below. */
  dismissBelow: integer('dismiss_below'),
  /** Set true only on a dismissal made while "Skip confirmation" was on: the Rejected list never shows it. */
  dismissQuiet: integer('dismiss_quiet', { mode: 'boolean' }),
  /** The job row's outcome, follow-up and statusChangedAt before a user's plain move; null on every other event. */
  undoJson: text('undo_json'),
  /** Set only when the AI moved a copy to Done: the match run that judged it (its output holds copyOf and confidence). */
  dupRun: integer('dup_run').references(() => runs.id),
  /** How the user finished a move to Done with outcome Abandoned; null for a pass, and on every older row. */
  ending: text('ending').$type<'noReply' | 'withdrew'>(),
  /** Set only when the still-open check closed the job: why (ClosedReason), as JSON. */
  closedJson: text('closed_json'),
  /** Set only when a copy the app had put aside came back because its original's post closed: that original's job id. */
  backFrom: integer('back_from'),
  /** Set only on the move "Same job" wrote (backlog 69): the `link_changes` row that undoes it. No foreign key: that row goes once its Undo has run out. */
  linkId: integer('link_id'),
}, (t) => [index('status_events_job_id_id_idx').on(t.jobId, t.id)]); // a job's newest event (the moved-copy reads)

/** Append-only log of the user's ratings ('score') and of AI re-scores under them ('rescore'); the current ratings are a fold over 'score' rows. */
export const ratingEvents = sqliteTable(
  'rating_events',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    jobId: integer('job_id')
      .notNull()
      .references(() => jobs.id),
    kind: text('kind').notNull(),
    by: text('by').notNull(),
    /** skills|level|location|pay|culture|overall; null on a rescore. */
    criterion: text('criterion'),
    /** 0-10; null = cleared. */
    value: integer('value'),
    /** The user's note about this criterion, trimmed to 500 characters on write; null for none. */
    note: text('note'),
    /** The AI's value of this criterion at that moment (its overall for `overall`); null when it has none. */
    aiValue: real('ai_value'),
    aiScore: real('ai_score'),
    /** The job's effective score after this event. */
    score: real('score'),
    scoreRunId: integer('score_run_id').references(() => runs.id),
    readRunId: integer('read_run_id').references(() => runs.id),
    /** The status event this signal belongs to (e.g. a rating given while rejecting); null for none. */
    statusEventId: integer('status_event_id').references(() => statusEvents.id),
    /** Set on the rows a Back to the AI's scores ('back'), its Undo ('undo') or a data migration ('migration') wrote; null for a hand rating. */
    source: text('source').$type<'back' | 'undo' | 'migration'>(),
    at: ts('at').notNull(),
  },
  (t) => [index('rating_events_job_id_idx').on(t.jobId, t.id)],
);

export const rounds = sqliteTable(
  'rounds',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    jobId: integer('job_id')
      .notNull()
      .references(() => jobs.id),
    n: integer('n').notNull(),
    kind: text('kind').notNull(),
    scheduledAt: ts('scheduled_at'),
    peopleJson: text('people_json'),
    notes: text('notes'),
    outcome: text('outcome'),
  },
  (t) => [index('rounds_job_id_idx').on(t.jobId)],
);

export const runs = sqliteTable(
  'runs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    jobId: integer('job_id')
      .notNull()
      .references(() => jobs.id),
    roundId: integer('round_id').references(() => rounds.id),
    kind: text('kind').notNull(),
    state: text('state').notNull(),
    attempts: integer('attempts').notNull().default(0),
    errorKind: text('error_kind'),
    error: text('error'),
    outputJson: text('output_json'),
    profileVersion: integer('profile_version'),
    model: text('model'),
    /** 'refresh' (research only): re-research the job's company even when its record is fresh. Null for a plain run. */
    intent: text('intent').$type<'refresh' | 'resume'>(), // resume: a match from before backlog 200; nothing queues a new one, restore re-queues a cut one
    createdAt: ts('created_at').notNull(),
    startedAt: ts('started_at'),
    finishedAt: ts('finished_at'),
  },
  (t) => [index('runs_state_created_idx').on(t.state, t.createdAt), index('runs_job_id_idx').on(t.jobId)],
);

export const profile = sqliteTable('profile', {
  id: integer('id').primaryKey(),
  linkedinText: text('linkedin_text'),
  linkedinImportedAt: ts('linkedin_imported_at'),
  linkedinLogin: text('linkedin_login'),
  linkedinLoginAt: ts('linkedin_login_at'),
  linkedinReadOkAt: ts('linkedin_read_ok_at'),
  linkedinSource: text('linkedin_source'),
  resumeFile: text('resume_file'),
  resumeText: text('resume_text'),
  prefsJson: text('prefs_json').notNull().default('{}'),
  version: integer('version').notNull().default(1),
  autoDismissOn: integer('auto_dismiss_on', { mode: 'boolean' }).notNull().default(false),
  autoDismissBelow: integer('auto_dismiss_below').notNull().default(6),
  /** Skip the Rejected automatically confirmation: a dismissal goes straight to Done. */
  autoDismissQuiet: integer('auto_dismiss_quiet', { mode: 'boolean' }).notNull().default(false),
  homeCity: text('home_city'),
  /** Whether the score prompt gets the preferences learned from the user's ratings. */
  useLearned: integer('use_learned', { mode: 'boolean' }).notNull().default(true),
  linkedinName: text('linkedin_name'),
  greenhouseAdded: integer('greenhouse_added', { mode: 'boolean' }),
  greenhouseLogin: text('greenhouse_login'),
  greenhouseLoginAt: ts('greenhouse_login_at'),
  /** Apply-for-me settings: the user's details for forms, as JSON. */
  applyJson: text('apply_json').notNull().default('{}'),
  /** When the agent stops for review before sending: always | unsure | never. */
  applyStop: text('apply_stop').notNull().default('unsure'),
  /** Review scope: page | end (anything else reads as page). */
  applyReviewAt: text('apply_review_at').notNull().default('page'),
  applyKeepOpenMin: integer('apply_keep_open_min').notNull().default(10),
  /** Most tool calls the AI may make per answer (chat, essay draft); 1-50. */
  toolCalls: integer('tool_calls').notNull().default(TOOL_CALLS_DEFAULT),
  /** The candidate's own instructions for how essay drafts should read (Fill the form); null = none saved. */
  essayInstructions: text('essay_instructions'),
  applyPaused: integer('apply_paused', { mode: 'boolean' }).notNull().default(false),
  /** Not read any more: the switch of Apply for me, removed (backlog 292). So are the other apply settings and the Greenhouse login of this table. */
  applyEnabled: integer('apply_enabled', { mode: 'boolean' }).notNull().default(false),
  /** The user's score weights as JSON; null = none saved, so the score weighs every criterion equally. */
  scoreWeights: text('score_weights'),
  /** Move a copy to Done by itself when the judge is at least `dupAutoMin` percent sure it is the same job. */
  dupAutoOn: integer('dup_auto_on', { mode: 'boolean' }).notNull().default(DUP_AUTO_DEFAULT.enabled),
  dupAutoMin: integer('dup_auto_min').notNull().default(DUP_AUTO_DEFAULT.min),
  learnRuleMin: integer('learn_rule_min').notNull().default(2),
  /** How often the posts in To decide are checked for having closed, in hours; null = off. */
  closedEveryHours: integer('closed_every_hours').default(24),
  /** Closings up to here were seen. */
  closedSeenAt: ts('closed_seen_at'),
  /** The last round of the check (LastCheck), as JSON. */
  lastCheckJson: text('last_check_json'),
});

/** Append-only answers to a moved or flagged copy: the newest row per (job, run, other) is the answer, `other` = `otherId ?? the run's copyOf`. same: 1 same job, 0 not the same, null = OK all (never counted). */
export const duplicateAnswers = sqliteTable('duplicate_answers', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  jobId: integer('job_id').notNull().references(() => jobs.id),
  runId: integer('run_id').notNull().references(() => runs.id),
  same: integer('same', { mode: 'boolean' }),
  at: ts('at').notNull(),
  /** The job the answer is about; null on a row written before it (= the run's `copyOf`). No foreign key: a hand job is hard-deleted. */
  otherId: integer('other_id'),
}, (t) => [index('duplicate_answers_run_id_job_id_idx').on(t.runId, t.jobId)]); // the per-poll read (by run) and a copy's answer for its run

/** One run of the learner; at most one is 'running' (the partial unique index makes the check-and-insert atomic). */
export const learnRuns = sqliteTable(
  'learn_runs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    state: text('state').notNull(),
    fresh: integer('fresh', { mode: 'boolean' }).notNull(),
    /** What started the run: 'auto' (after new lessons) or 'manual' (Learn now, Try again, Learn again). */
    trigger: text('trigger').$type<'auto' | 'manual'>(),
    rated: integer('rated').notNull(),
    weight: real('weight').notNull(),
    /** The newest rating event the run read: the cursor for "new lessons". */
    maxEventId: integer('max_event_id').notNull(),
    jobIds: text('job_ids', { mode: 'json' }).$type<number[]>().notNull(),
    /** The (id, rev) of every active preference when the run started. */
    sentIds: text('sent_ids', { mode: 'json' }).$type<{ id: number; rev: number }[]>().notNull(),
    error: text('error'),
    model: text('model'),
    startedAt: ts('started_at').notNull(),
    finishedAt: ts('finished_at'),
    maxStatusEventId: integer('max_status_event_id'),
    droppedJson: text('dropped_json', { mode: 'json' }).$type<string[]>(),
  },
  (t) => [uniqueIndex('learn_runs_one_running').on(t.state).where(sql`${t.state} = 'running'`)],
);

/** A preference the scorer reads: learned from the user's ratings (origin 'learned') or written by them ('user'). */
export const learnedPrefs = sqliteTable('learned_prefs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  text: text('text').notNull(),
  /** Null on a preference the user wrote; a learned row keeps its criterion and direction when edited. */
  criterion: text('criterion'),
  direction: text('direction'),
  origin: text('origin').notNull(),
  /** active | deleted | replaced */
  state: text('state').notNull().default('active'),
  /** Bumped on every edit, delete and restore, so a learn run can tell the row changed under it. */
  rev: integer('rev').notNull().default(0),
  support: integer('support'),
  learnRunId: integer('learn_run_id').references(() => learnRuns.id),
  createdAt: ts('created_at').notNull(),
  updatedAt: ts('updated_at').notNull(),
  deletedAt: ts('deleted_at'),
  kind: text('kind').notNull().default('pref').$type<'pref' | 'dealbreaker'>(),
  jobsJson: text('jobs_json', { mode: 'json' }).$type<number[]>(),
  block: text('block').$type<'conflict' | 'newer'>(),
  blockWhy: text('block_why'),
  userOn: integer('user_on', { mode: 'boolean' }),
  lineageId: integer('lineage_id'),
});

/** A saved web search: what to look for, where, how often, and how many links one run may add. */
export const searches = sqliteTable('searches', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  queries: text('queries').notNull(),
  sites: text('sites').notNull(),
  /** Null = manual only; else 12 | 24 | 72 | 168. */
  everyHours: integer('every_hours'),
  cap: integer('cap').notNull().default(15),
  nextRunAt: ts('next_run_at'),
  createdAt: ts('created_at').notNull(),
  updatedAt: ts('updated_at').notNull(),
  /** Set by Delete search: the row, its runs and hits stay so a job it added keeps the reader's private-address guard; every route hides it. */
  deletedAt: ts('deleted_at'),
});

/** One run of a search; at most one is 'running' (the partial unique index makes the check-and-insert atomic). */
export const searchRuns = sqliteTable(
  'search_runs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    searchId: integer('search_id').notNull().references(() => searches.id),
    trigger: text('trigger').$type<'schedule' | 'catch_up' | 'manual'>().notNull(),
    state: text('state').$type<'running' | 'done' | 'failed'>().notNull(),
    phase: text('phase'),
    error: text('error'),
    costUsd: real('cost_usd'),
    found: integer('found').notNull().default(0),
    added: integer('added').notNull().default(0),
    note: text('note'),
    /** JSON of AdapterResults ({windowStart, entries}): {windowStart, entries: []} from the run's insert, entries filled when the run's adapters finish; null only on runs started before the time-windowed search change. */
    adapterResults: text('adapter_results'),
    startedAt: ts('started_at').notNull(),
    finishedAt: ts('finished_at'),
  },
  (t) => [uniqueIndex('search_runs_one_running').on(t.state).where(sql`${t.state} = 'running'`)],
);

/** Every link a run returned, with what became of it. `search_hits_run_id` pays on the hits endpoint's per-run read: it turns that read into a seek, and without it every read is a full scan of the hits table. The runs view's grouped count reaches for it too, but the win there is the grouping, not the index. */
export const searchHits = sqliteTable(
  'search_hits',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    runId: integer('run_id').notNull().references(() => searchRuns.id),
    url: text('url').notNull(),
    urlKey: text('url_key').notNull(),
    title: text('title').notNull(),
    company: text('company'),
    location: text('location'),
    workMode: text('work_mode'),
    salary: text('salary'),
    snippet: text('snippet').notNull(),
    verdict: text('verdict').$type<'added' | 'dropped' | 'over_cap'>().notNull(),
    reason: text('reason'),
    detail: text('detail'),
    jobId: integer('job_id').references(() => jobs.id),
    addedAnywayJobId: integer('added_anyway_job_id').references(() => jobs.id),
  },
  (t) => [index('search_hits_url_key').on(t.urlKey), index('search_hits_run_id').on(t.runId)],
);

/** Adapter health for one (search, domain): `consecutiveFailures` (incremented on error/stale, reset on ok) drives the warning chip;
 * `probeOk`/`probedAt` cache the last liveness-probe verdict so a re-probe is skipped while it is fresh. */
export const searchAdapterState = sqliteTable(
  'search_adapter_state',
  {
    searchId: integer('search_id')
      .notNull()
      .references(() => searches.id),
    domain: text('domain').notNull(),
    consecutiveFailures: integer('consecutive_failures').notNull().default(0),
    lastError: text('last_error'),
    /** The cached probe verdict: 1 lane session confirmed, 0 negative, null never probed; with `probedAt` it feeds the weekly re-probe gate. */
    probeOk: integer('probe_ok'),
    probedAt: ts('probed_at'),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [uniqueIndex('search_adapter_state_unique').on(t.searchId, t.domain)],
);

/** What an apply run recorded in `fields_json`. */
/** `maybeSent`: the user may have sent under control (restart asks, I8): a carrying non-GET after the form was seen, or any counted send in an assumed period (control taken before it was) or after your press of a control that sends the form.
 * `cleanup`: the origins the run loaded, whose site storage is cleared once it ends unsent (boot clears what a restart left). */
export type RunJson = Omit<ApplyRecord, 'host'> & { filled: boolean; host: string | null; screenshot: string | null; maybeSent?: boolean; /** The run is at `confirm` because of the person's own send, not an agent's press. */ youSent?: boolean; cleanup?: string[]; /** companyKey of the job's company, for Q-C. */ companyKey?: string; /** The job already applied to that stopped this run (applied-before, copy-applied). */ appliedBefore?: number; /** The URL of the first read where the form was seen. */ landedUrl?: string; /** A queued run put back by a copy-pending stop: the job whose "Did it go through?" it waits on. */ waitOn?: number; /** The last web page the run's browser was on. */ lastUrl?: string; /** The stopped run this one reopens. */ reopenOf?: number };

const inList = (xs: readonly string[]) => sql.raw(`(${xs.map((x) => `'${x}'`).join(',')})`);

/**
 * One agent application. Two partial unique indexes: one run holds the browser slot at a time,
 * and a job has at most one open run.
 */
export const applyRuns = sqliteTable(
  'apply_runs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    jobId: integer('job_id')
      .notNull()
      .references(() => jobs.id),
    state: text('state').notNull(),
    pos: integer('pos'),
    reason: text('reason'),
    /** JSON of RunJson. */
    fieldsJson: text('fields_json'),
    stepsJson: text('steps_json'),
    startedAt: ts('started_at'),
    endedAt: ts('ended_at'),
    createdAt: ts('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('apply_runs_one_slot').on(sql`(1)`).where(sql`${t.state} in ${inList(APPLY_SLOT_STATES)}`),
    uniqueIndex('apply_runs_one_open_per_job').on(t.jobId).where(sql`${t.state} in ${inList(APPLY_OPEN_STATES)}`),
  ],
);

/** An answer the user told the agent to remember; `key` is the normalised question. */
export const savedAnswers = sqliteTable('saved_answers', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  key: text('key').notNull().unique(),
  question: text('question').notNull(),
  answer: text('answer').notNull(),
  uses: integer('uses').notNull().default(0),
  /** Company name of the last use. */
  lastUsedOn: text('last_used_on'),
});

/** The side chat about one job; an assistant row carries how its answer ended, a user row never does. */
export const chatMessages = sqliteTable(
  'chat_messages',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    jobId: integer('job_id')
      .notNull()
      .references(() => jobs.id),
    role: text('role', { enum: ['user', 'assistant'] }).notNull(),
    text: text('text').notNull(),
    outcome: text('outcome', { enum: ['done', 'stopped', 'error'] }),
    error: text('error'),
    costUsd: real('cost_usd'),
    /** JSON of the answer's Trace (tool calls, servers down); null on rows saved before it existed. */
    traceJson: text('trace_json'),
    createdAt: ts('created_at').notNull(),
  },
  (t) => [
    index('chat_messages_job_id_idx').on(t.jobId),
    check('chat_role_outcome', sql`role in ('user','assistant') and (outcome in ('done','stopped','error') or outcome is null)`),
    check('chat_assistant_has_outcome', sql`(role = 'assistant') = (outcome is not null)`),
  ],
);

/** A Model Context Protocol server the agent may call. One `reports` row at most; any number of `custom`. */
export const mcpServers = sqliteTable(
  'mcp_servers',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    name: text('name').notNull(),
    /** 'reports' | 'custom' */
    kind: text('kind').notNull(),
    /** JSON: {bin, roots:[{root, include, folders}]} for reports, { argv } for custom. */
    configJson: text('config_json').notNull(),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    /** JSON array of McpFeature ids. */
    featuresJson: text('features_json').notNull().default('[]'),
    /** JSON of the last McpTest. */
    testJson: text('test_json'),
    createdAt: ts('created_at').notNull(),
  },
  (t) => [uniqueIndex('mcp_servers_one_reports').on(t.kind).where(sql`${t.kind} = 'reports'`)],
);

/** The candidate's dated skill list, the user's edits and the skill settings: one row, id 1. A missing row reads as the column defaults. */
export const skillList = sqliteTable('skill_list', {
  id: integer('id').primaryKey(),
  resumeKey: text('resume_key'),
  listJson: text('list_json'),
  editsJson: text('edits_json').notNull().default('{}'),
  windowYears: integer('window_years').notNull().default(5),
  share: integer('share').notNull().default(80),
  mode: text('mode', { enum: ['off', 'on'] }).notNull().default('off'),
  state: text('state', { enum: ['none', 'running', 'done', 'failed'] }).notNull().default('none'),
  error: text('error'),
  /** Hashes of the texts the list was made from; null = none. `resumeKey` is the key of the same texts. */
  resumeHash: text('resume_hash'),
  linkedinHash: text('linkedin_hash'),
  autoResume: integer('auto_resume', { mode: 'boolean' }).notNull().default(true),
  autoLinkedin: integer('auto_linkedin', { mode: 'boolean' }).notNull().default(true),
  madeAt: ts('made_at'),
  /** The key of the texts of the latest list call, written when it starts. */
  triedKey: text('tried_key'),
  /** JSON of the list before the latest read that changed it, with its hashes, key and date; what Undo puts back. */
  prevJson: text('prev_json'),
  /** After Stop or Undo: no read starts by itself for the texts with this key. */
  heldKey: text('held_key'),
  heldWhy: text('held_why', { enum: ['stopped', 'undone'] }),
});

/** One dated report that was read, or tried. */
export const reportFiles = sqliteTable(
  'report_files',
  {
    path: text('path').primaryKey(),
    folder: text('folder').notNull(),
    day: text('day').notNull(),
    title: text('title').notNull(),
    hash: text('hash').notNull(),
    /** JSON: [{name, kind?}]. */
    skillsJson: text('skills_json').notNull().default('[]'),
    how: text('how', { enum: ['line', 'ai', 'failed', 'hidden'] }).notNull(),
    readAt: ts('read_at').notNull(),
  },
);

/** The reading of the reports and the user's answers on what it found: one row, id 1. */
export const reportScan = sqliteTable('report_scan', {
  id: integer('id').primaryKey(),
  state: text('state', { enum: ['idle', 'running', 'stopped', 'failed', 'done'] }).notNull().default('idle'),
  error: text('error'),
  readAt: ts('read_at'),
  /** JSON: the folders left out. */
  leftOutJson: text('left_out_json').notNull().default('[]'),
  /** JSON: {skillKey: {name, answer: 'yes' | 'no'}}. */
  answersJson: text('answers_json').notNull().default('{}'),
});

/** One job's skill match, and its place in the worker's queue: the queue is these rows. */
export const skillMatches = sqliteTable(
  'skill_matches',
  {
    jobId: integer('job_id')
      .primaryKey()
      .references(() => jobs.id),
    /** The read the page text below was kept from. */
    pageReadId: integer('page_read_id'),
    pageText: text('page_text'),
    /** The read the reply below was matched against. */
    readRunId: integer('read_run_id'),
    resumeKey: text('resume_key'),
    source: text('source', { enum: ['page', 'summary'] }),
    replyJson: text('reply_json'),
    model: text('model'),
    costUsd: real('cost_usd'),
    matchedAt: ts('matched_at'),
    ms: integer('ms'),
    state: text('state', { enum: ['none', 'queued', 'running', 'done', 'failed'] }).notNull().default('none'),
    attempts: integer('attempts').notNull().default(0),
    error: text('error'),
    queuedAt: ts('queued_at'),
    /** 1: this job's filter decision waits for its match. */
    owed: integer('owed').notNull().default(0),
  },
  (t) => [index('skill_matches_state_queued').on(t.state, t.queuedAt)],
);

/** Other posts of the same opening that research found, one row per job and post; a removed one stays, marked. */
export const jobPosts = sqliteTable(
  'job_posts',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    jobId: integer('job_id')
      .notNull()
      .references(() => jobs.id, { onDelete: 'cascade' }),
    url: text('url').notNull(),
    urlKey: text('url_key').notNull(),
    site: text('site').notNull(),
    title: text('title'),
    employer: integer('employer', { mode: 'boolean' }).notNull().default(false),
    confidence: integer('confidence').notNull(),
    createdAt: ts('created_at').notNull(),
    removedAt: ts('removed_at'),
    removedBy: text('removed_by').$type<'person' | 'answer' | 'both'>(),
    /** When the person linked it (backlog 69): it always counts as a post of this job. Null for one research found. */
    linkedAt: ts('linked_at'),
  },
  (t) => [uniqueIndex('job_posts_job_id_url_key').on(t.jobId, t.urlKey), index('job_posts_url_key').on(t.urlKey)],
);

/** What one link, move, "Same job" or unlink changed (links.service.ts), for its Undo; gone once that has run out. */
export const linkChanges = sqliteTable('link_changes', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  at: ts('at').notNull(),
  json: text('json').notNull(),
});

/** The career record and its reading (backlog 245), one row (id 1). */
export const career = sqliteTable('career', {
  id: integer('id').primaryKey(),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(false),
  state: text('state', { enum: ['none', 'running', 'done', 'failed', 'stopped'] }).notNull().default('none'),
  error: text('error'),
  careerJson: text('career_json'),
  /** LinkedIn's certifications and education pages, text by page: kept here only, never in the profile text. */
  pagesJson: text('pages_json'),
  /** The texts merged into the record; LinkedIn's is the profile text and the pages. */
  resumeHash: text('resume_hash'),
  linkedinHash: text('linkedin_hash'),
  resumeReadAt: ts('resume_read_at'),
  linkedinReadAt: ts('linkedin_read_at'),
  /** Set by Stop: these texts are not read again by themselves. */
  heldKey: text('held_key'),
  /** +1 on each change of `careerJson`. */
  version: integer('version').notNull().default(0),
  /** Days after a job is Done until the files of its resumes are deleted (backlog 251). */
  cleanDays: integer('clean_days').notNull().default(90),
});

/** An approved resume (backlog 246): the general one has no job (at most one), or one per job. */
export const resumes = sqliteTable('resumes', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  jobId: integer('job_id').unique(),
  approvedJson: text('approved_json').notNull(),
  approvedText: text('approved_text').notNull(),
  approvedPdf: blob('approved_pdf', { mode: 'buffer' }).notNull(),
  approvedHash: text('approved_hash').notNull(),
  approvedAt: ts('approved_at').notNull(),
  updatedAt: ts('updated_at').notNull(),
  /** A job's only (backlog 248): `{draft, ids, contact, gaps}` as approved, for Changes and Edit. */
  draftJson: text('draft_json'),
  /** When the clean-up deleted the file (backlog 251): `approvedPdf` is empty from then on, and is printed again from the words. */
  fileCleanedAt: ts('file_cleaned_at'),
}, () => [uniqueIndex('resumes_one_general').on(sql`(1)`).where(sql`job_id is null`)]);

/** What went to an employer (backlog 249), as it was: a later edit or approval changes nothing here. Delete on a sent one and Purge now take
 * the job's own (backlog 251). `sentAt` null: the
 * extension attached it, and nobody said yet that it was sent (at most one per job). Undo of "I applied" takes its copy with the event. */
export const sentResumes = sqliteTable('sent_resumes', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  jobId: integer('job_id').notNull().references(() => jobs.id, { onDelete: 'cascade' }),
  statusEventId: integer('status_event_id').references(() => statusEvents.id, { onDelete: 'cascade' }),
  source: text('source', { enum: ['job', 'general', 'uploaded'] }).notNull(),
  name: text('name').notNull(),
  mimeType: text('mime_type').notNull(),
  file: blob('file', { mode: 'buffer' }).notNull(),
  text: text('text'),
  docJson: text('doc_json'),
  draftJson: text('draft_json'),
  attachedAt: ts('attached_at').notNull(),
  sentAt: ts('sent_at'),
  /** As on `resumes`: `file` is empty from then on. */
  fileCleanedAt: ts('file_cleaned_at'),
}, (t) => [index('sent_resumes_job').on(t.jobId), index('sent_resumes_event').on(t.statusEventId)]);

/** An application form the person submitted after Fill the form (backlog 287): what the page held at the press. `key` is the extension's, so a
 * send told twice is one. `open`: the site did not say if it was sent. `dropped`: the person said no; deleted once that can no longer be undone. */
export const sentForms = sqliteTable('sent_forms', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  key: text('key').notNull().unique(),
  jobId: integer('job_id').notNull().references(() => jobs.id, { onDelete: 'cascade' }),
  /** The move to Applied it made; its Undo takes this with it. */
  statusEventId: integer('status_event_id').references(() => statusEvents.id, { onDelete: 'cascade' }),
  state: text('state', { enum: ['open', 'sent', 'dropped'] }).notNull(),
  /** Who said that it was sent. */
  saidBy: text('said_by', { enum: ['site', 'user'] }),
  /** When Submit was pressed. */
  at: ts('at').notNull(),
  pageUrl: text('page_url').notNull(),
  /** `{answers, selfId, file, archivedAt}`. */
  formJson: text('form_json').notNull(),
  /** The kept copy of the resume, where no move was made. */
  sentResumeId: integer('sent_resume_id').references(() => sentResumes.id, { onDelete: 'set null' }),
  droppedAt: ts('dropped_at'),
}, (t) => [index('sent_forms_job').on(t.jobId), index('sent_forms_event').on(t.statusEventId)]);

/** Wording suggestions for a resume (backlog 247): the general one has no job (at most one), or one per job. */
export const resumeDrafts = sqliteTable('resume_drafts', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  jobId: integer('job_id').unique(),
  /** `deleted`: a job's resume was deleted with its words; the row says that there was one. */
  state: text('state', { enum: ['none', 'ready', 'failed', 'stopped', 'approved', 'deleted'] }).notNull().default('none'),
  error: text('error'),
  draftJson: text('draft_json'),
  recordVersion: integer('record_version'),
  dismissedJson: text('dismissed_json').notNull().default('[]'),
  /** What Approve replaced: the career record and its version, and the approved resume row. */
  undoJson: text('undo_json'),
  undoPdf: blob('undo_pdf', { mode: 'buffer' }),
  /** Set while suggestions are being found. */
  findingAt: ts('finding_at'),
  madeAt: ts('made_at'),
  updatedAt: ts('updated_at').notNull(),
}, () => [uniqueIndex('resume_drafts_one_general').on(sql`(1)`).where(sql`job_id is null`)]);
