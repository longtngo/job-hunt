import { index, integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';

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
});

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
    /** The AI's value of this criterion at that moment (its overall for `overall`); null when it has none. */
    aiValue: real('ai_value'),
    aiScore: real('ai_score'),
    /** The job's effective score after this event. */
    score: real('score'),
    scoreRunId: integer('score_run_id').references(() => runs.id),
    readRunId: integer('read_run_id').references(() => runs.id),
    /** The status event this signal belongs to (e.g. a rating given while rejecting); null for none. */
    statusEventId: integer('status_event_id').references(() => statusEvents.id),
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
    intent: text('intent').$type<'refresh'>(),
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
  autoDismissBelow: integer('auto_dismiss_below').notNull().default(5),
  homeCity: text('home_city'),
});
