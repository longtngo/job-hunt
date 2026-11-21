import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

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
  sourceText: text('source_text'),
  notes: text('notes'),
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
});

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
  resumeFile: text('resume_file'),
  resumeText: text('resume_text'),
  prefsJson: text('prefs_json').notNull().default('{}'),
  version: integer('version').notNull().default(1),
  autoDismissOn: integer('auto_dismiss_on', { mode: 'boolean' }).notNull().default(false),
  autoDismissBelow: integer('auto_dismiss_below').notNull().default(5),
});
